import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  academicYear,
  countedStudents,
  currentPlan,
  eq,
  schoolClass,
  section,
  sql,
  student,
  type Tx,
} from '@attloc/db';
import {
  classKey,
  classSuggestionKey,
  mobileSchema,
  parseGender,
  parseLooseDate,
} from '@attloc/shared';
import { authOf, requireRole } from '../../auth.js';
import { audit, inSchool, stamp } from '../../context.js';
import { AppError, badRequest } from '../../errors.js';
import { loginsFor } from '../../logins.js';
import { limitMessage } from '../billing/plan.js';
import { todayIst } from '../fees/util.js';
import { aadhaarSchema, createStudent } from './schemas.js';
import type { CreateStudent } from './routes.js';

/*
 * Student import from Excel (FR-STU-03). The browser reads the file and maps its columns to
 * these fields; the API checks every row, matches class names (with near-match suggestions
 * such as "5th" for "5"), and saves all rows or none.
 */

export const IMPORT_FIELDS = [
  'admissionNo',
  'fullName',
  'firstName',
  'lastName',
  'dob',
  'gender',
  'className',
  'sectionName',
  'rollNo',
  'address',
  'admittedOn',
  'bloodGroup',
  'aadhaar',
  'fatherName',
  'fatherMobile',
  'motherName',
  'motherMobile',
  'guardianName',
  'guardianMobile',
] as const;
type Field = (typeof IMPORT_FIELDS)[number];

const MAX_ROWS = 2000;

const importBody = z.object({
  rows: z
    .array(
      z.object({
        row: z.number().int().positive(),
        values: z.partialRecord(z.enum(IMPORT_FIELDS), z.string().max(500).nullable()),
      }),
    )
    .min(1, 'The file has no rows')
    .max(MAX_ROWS, `Import up to ${MAX_ROWS} students at a time`),
  /** Class names in the file mapped to an existing class id, or "new" to add them. */
  classChoices: z.record(z.string(), z.union([z.uuid(), z.literal('new')])).default({}),
  /** Add classes and sections that are not set up yet (Admins only). */
  createMissing: z.boolean().default(false),
});

interface ClassInfo {
  name: string;
  status: 'found' | 'suggested' | 'new';
  classId?: string;
  suggestion?: { id: string; name: string };
}

const BLOOD = /^(A|B|AB|O)\s*([+-]|\s*\+?ve|\s*-ve|\s*pos(itive)?|\s*neg(ative)?)$/i;

function bloodGroup(v: string): string | null {
  const m = BLOOD.exec(v.trim());
  if (!m) return null;
  const negative = /-|neg/i.test(m[2]!);
  return `${m[1]!.toUpperCase()}${negative ? '-' : '+'}`;
}

/** One sheet row to the add-student shape, or the problems with it. */
function toStudent(
  values: Partial<Record<Field, string | null>>,
  classId: string | undefined,
  sectionId: string | null,
): { input?: CreateStudent; problems: string[] } {
  const v = (f: Field) => values[f]?.trim() || undefined;
  const problems: string[] = [];

  let firstName = v('firstName');
  let lastName = v('lastName');
  if (!firstName && v('fullName')) {
    const parts = v('fullName')!.split(/\s+/);
    firstName = parts[0];
    lastName = parts.slice(1).join(' ') || undefined;
  }
  if (!firstName) problems.push('Student name is missing');

  const date = (f: Field, label: string) => {
    const raw = v(f);
    if (!raw) return undefined;
    const d = parseLooseDate(raw);
    if (!d) problems.push(`${label} "${raw}" is not a date (use DD-MM-YYYY)`);
    return d ?? undefined;
  };
  const dob = date('dob', 'Date of birth');
  const admittedOn = date('admittedOn', 'Admission date');

  let gender: CreateStudent['gender'];
  if (v('gender')) {
    gender = parseGender(v('gender')!);
    if (!gender) problems.push(`Gender "${v('gender')}" is not Boy/Girl/M/F`);
  }

  let rollNo: number | undefined;
  if (v('rollNo')) {
    rollNo = Number(v('rollNo'));
    if (!Number.isInteger(rollNo) || rollNo < 1 || rollNo > 999) {
      problems.push(`Roll no. "${v('rollNo')}" is not a number`);
      rollNo = undefined;
    }
  }

  const guardians: CreateStudent['guardians'] = [];
  for (const relation of ['father', 'mother', 'guardian'] as const) {
    const name = v(`${relation}Name`);
    const rawMobile = v(`${relation}Mobile`);
    if (!rawMobile) continue;
    const mobile = mobileSchema.safeParse(rawMobile);
    if (!mobile.success) {
      problems.push(
        `${relation[0]!.toUpperCase()}${relation.slice(1)}'s mobile "${rawMobile}" is not a 10-digit number`,
      );
      continue;
    }
    if (guardians.some((g) => g.mobile === mobile.data)) continue; // same number twice
    guardians.push({
      relation,
      name:
        name ?? `${relation[0]!.toUpperCase()}${relation.slice(1)} of ${firstName ?? 'student'}`,
      mobile: mobile.data,
      isPrimary: guardians.length === 0,
      receivesMessages: true,
    });
  }
  if (guardians.length === 0 && !problems.some((p) => p.includes('mobile'))) {
    problems.push('No parent mobile number');
  }

  const sensitive: NonNullable<CreateStudent['sensitive']> = {};
  if (v('bloodGroup')) {
    const bg = bloodGroup(v('bloodGroup')!);
    if (bg) sensitive.bloodGroup = bg as typeof sensitive.bloodGroup;
    else problems.push(`Blood group "${v('bloodGroup')}" is not recognised`);
  }
  if (v('aadhaar')) {
    const a = aadhaarSchema.safeParse(v('aadhaar'));
    if (a.success) sensitive.aadhaar = a.data;
    else problems.push('Aadhaar number is not 12 digits');
  }

  if (problems.length > 0 || !classId) return { problems };
  const parsed = createStudent.safeParse({
    admissionNo: v('admissionNo'),
    firstName,
    lastName,
    dob,
    gender,
    address: v('address'),
    admittedOn,
    enrolment: { classId, sectionId, rollNo },
    guardians,
    ...(Object.keys(sensitive).length ? { sensitive } : {}),
  });
  if (!parsed.success) {
    return { problems: parsed.error.issues.map((i) => `${i.path.join(' ')}: ${i.message}`) };
  }
  return { input: parsed.data, problems };
}

type InsertStudent = (
  tx: Tx,
  req: FastifyRequest,
  input: CreateStudent,
  logins: string[],
  year: typeof academicYear.$inferSelect,
) => Promise<string>;

export function registerStudentImport(app: FastifyInstance, insertStudent: InsertStudent) {
  async function run(req: FastifyRequest, commit: boolean) {
    const body = importBody.parse(req.body);
    const auth = authOf(req);
    const isAdmin = auth.roles.includes('admin');
    if (body.createMissing && !isAdmin) {
      throw new AppError(403, 'forbidden', 'Only an Admin can add new classes and sections.');
    }

    // Parent logins are platform rows outside the school transaction: make them first.
    let logins = new Map<string, string>();
    if (commit) {
      const people = body.rows.flatMap((r) =>
        (['father', 'mother', 'guardian'] as const).flatMap((rel) => {
          const m = mobileSchema.safeParse(r.values[`${rel}Mobile`] ?? '');
          return m.success
            ? [{ mobile: m.data, name: r.values[`${rel}Name`]?.trim() || 'Parent' }]
            : [];
        }),
      );
      // Do not create logins for a file that will be refused: check first, without saving.
      const check = await inSchool(app, req, (tx) => evaluate(tx, false));
      if (
        check.errors.length > 0 ||
        check.limit ||
        check.classes.some((c) => c.status === 'suggested')
      ) {
        return { ...check, imported: 0 };
      }
      logins = await loginsFor(app, req, people);
    }
    return inSchool(app, req, (tx) => evaluate(tx, commit));

    async function evaluate(tx: Tx, save: boolean) {
      const [year] = await tx.select().from(academicYear).where(eq(academicYear.isCurrent, true));
      if (!year) throw badRequest('Set up the current academic year first.');

      // Classes: exact name, the school's choice for a near match, or new.
      const existing = await tx
        .select({ id: schoolClass.id, name: schoolClass.name })
        .from(schoolClass);
      const byKey = new Map(existing.map((c) => [classKey(c.name), c]));
      const bySuggestion = new Map(existing.map((c) => [classSuggestionKey(c.name), c]));
      const classes = new Map<string, ClassInfo>();
      for (const r of body.rows) {
        const name = r.values.className?.trim();
        if (!name || classes.has(name)) continue;
        const choice = body.classChoices[name];
        const exact = byKey.get(classKey(name));
        if (choice && choice !== 'new') {
          const c = existing.find((x) => x.id === choice);
          if (!c) throw badRequest(`The class chosen for "${name}" was not found.`);
          classes.set(name, { name, status: 'found', classId: c.id });
        } else if (exact) {
          classes.set(name, { name, status: 'found', classId: exact.id });
        } else if (!choice && bySuggestion.get(classSuggestionKey(name))) {
          const s = bySuggestion.get(classSuggestionKey(name))!;
          classes.set(name, { name, status: 'suggested', suggestion: { id: s.id, name: s.name } });
        } else {
          classes.set(name, { name, status: 'new' });
        }
      }

      if (save && body.createMissing) {
        const fresh = [...classes.values()].filter((c) => c.status === 'new');
        const [{ maxOrder }] = (await tx
          .select({ maxOrder: sql<number>`coalesce(max(${schoolClass.sortOrder}), 0)::int` })
          .from(schoolClass)) as [{ maxOrder: number }];
        for (const [i, c] of fresh.entries()) {
          const [row] = await tx
            .insert(schoolClass)
            .values({
              schoolId: auth.schoolId,
              name: c.name,
              sortOrder: maxOrder + (i + 1) * 10,
              ...stamp(req, 'create'),
            })
            .returning({ id: schoolClass.id });
          c.classId = row!.id;
          await audit(tx, req, 'create', 'class', row!.id, { name: c.name, from: 'import' });
        }
      }

      // Sections of the current year, by class and lower-case name.
      const sections = await tx
        .select({ id: section.id, classId: section.classId, name: section.name })
        .from(section)
        .where(eq(section.academicYearId, year.id));
      const sectionKey = (classId: string, name: string) =>
        `${classId}|${name.trim().toLowerCase()}`;
      const sectionIds = new Map(sections.map((s) => [sectionKey(s.classId, s.name), s.id]));
      const newSections = new Map<string, { className: string; sectionName: string }>();

      // Admission numbers already used, in the school or earlier in the file.
      const given = body.rows
        .map((r) => r.values.admissionNo?.trim())
        .filter((x): x is string => !!x);
      const taken = new Set(
        given.length
          ? (
              await tx
                .select({ no: student.admissionNo })
                .from(student)
                .where(
                  sql`${student.admissionNo} in (${sql.join(
                    given.map((g) => sql`${g}`),
                    sql`, `,
                  )})`,
                )
            ).map((r) => r.no)
          : [],
      );
      const seen = new Set<string>();

      const errors: { row: number; messages: string[] }[] = [];
      const ready: { row: number; input: CreateStudent }[] = [];
      for (const r of body.rows) {
        const problems: string[] = [];
        const className = r.values.className?.trim();
        const cls = className ? classes.get(className) : undefined;
        if (!className) problems.push('Class is missing');
        else if (cls?.status === 'new' && !body.createMissing) {
          problems.push(`Class "${className}" is not set up`);
        }

        let sectionId: string | null = null;
        const sectionName = r.values.sectionName?.trim();
        if (
          sectionName &&
          cls &&
          cls.status !== 'suggested' &&
          (cls.classId || body.createMissing)
        ) {
          const id = cls.classId ? sectionIds.get(sectionKey(cls.classId, sectionName)) : undefined;
          if (id) sectionId = id;
          else if (!body.createMissing)
            problems.push(`Section "${className} ${sectionName}" is not set up`);
          else {
            newSections.set(`${className}|${sectionName.toLowerCase()}`, {
              className: className!,
              sectionName,
            });
            if (save && cls.classId) {
              const [row] = await tx
                .insert(section)
                .values({
                  schoolId: auth.schoolId,
                  academicYearId: year.id,
                  classId: cls.classId,
                  name: sectionName,
                  ...stamp(req, 'create'),
                })
                .returning({ id: section.id });
              sectionIds.set(sectionKey(cls.classId, sectionName), row!.id);
              sectionId = row!.id;
              await audit(tx, req, 'create', 'section', row!.id, {
                name: sectionName,
                from: 'import',
              });
            }
          }
        }

        const adm = r.values.admissionNo?.trim();
        if (adm) {
          if (taken.has(adm)) problems.push(`Admission no. ${adm} is already used`);
          else if (seen.has(adm)) problems.push(`Admission no. ${adm} is in the file twice`);
          seen.add(adm);
        }

        // A placeholder id lets the row be checked before new classes exist.
        const classId = cls?.classId ?? (cls ? '00000000-0000-7000-8000-000000000000' : undefined);
        const { input, problems: rowProblems } = toStudent(r.values, classId, sectionId);
        problems.push(...rowProblems);
        if (problems.length > 0) errors.push({ row: r.row, messages: problems });
        else if (input) ready.push({ row: r.row, input });
      }

      const summary = {
        total: body.rows.length,
        valid: ready.length,
        errors: errors.slice(0, 200),
        errorCount: errors.length,
        classes: [...classes.values()].map(({ classId: _id, ...c }) => c),
        newSections: [...newSections.values()],
        imported: 0,
      };
      // Free plan cap (FR-BIL-01): refuse the whole file, with the upgrade prompt.
      const p = await currentPlan(tx, authOf(req).schoolId, todayIst());
      const counted = await countedStudents(tx, authOf(req).schoolId);
      const limit =
        ready.length > 0 && counted + ready.length > p.studentLimit
          ? limitMessage(p.name, p.studentLimit, counted, ready.length)
          : null;
      if (!save || errors.length > 0 || limit) return { ...summary, limit };

      for (const { input } of ready) {
        await insertStudent(
          tx,
          req,
          input,
          input.guardians.map((g) => logins.get(g.mobile)!),
          year,
        );
      }
      await audit(tx, req, 'create', 'student_import', year.id, {
        students: ready.length,
        newClasses: summary.classes.filter((c) => c.status === 'new').map((c) => c.name),
        newSections: summary.newSections,
      });
      return { ...summary, limit, imported: ready.length };
    }
  }

  const office = { preHandler: requireRole(['admin', 'accountant']) };
  /** Check a file without saving anything. */
  app.post('/students/import/check', office, (req) => run(req, false));
  /** Save every row, or none if any row has a problem. */
  app.post('/students/import', office, (req) => run(req, true));
}
