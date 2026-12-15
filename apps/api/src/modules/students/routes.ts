import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  createDuesForStudent,
  academicYear,
  and,
  asc,
  eq,
  enrolment,
  guardian,
  inArray,
  schoolClass,
  schoolMembership,
  section,
  sectionSubject,
  sql,
  student,
  studentGuardian,
  studentSensitive,
  type Tx,
} from '@attloc/db';
import { authOf, requireRole, STAFF, ADMIN, type Auth } from '../../auth.js';
import { audit, inSchool, stamp } from '../../context.js';
import { AppError, badRequest, notFound } from '../../errors.js';
import { loginFor } from '../../logins.js';
import { idParam } from '../setup/common.js';
import { admitFromEnquiry } from '../enquiries/routes.js';
import { registerDocuments } from './documents.js';
import { registerStudentImport } from './import.js';
import {
  createStudent,
  guardianInput,
  guardianLink,
  guardianUpdate,
  healthInput,
  listQuery,
  moveSection,
  sensitiveFields,
  statusChange,
  updateStudent,
} from './schemas.js';
import type { z } from 'zod';
import { assertStudentRoom } from '../billing/plan.js';

/*
 * Students and their parents (WBS 1.4.3: FR-STU-01..05, FR-STU-09, FR-ACC-06, CHG-17, H2, H4).
 *
 * Who sees what (security design §10, pre-build review H4):
 * - Admin and Accountant add and edit students. Aadhaar is only ever shown masked.
 * - Teachers see the students of sections they teach, without identity documents.
 * - Health notes: Admin and the class teacher only, and every view is logged.
 * - Each parent mobile gets an Attloc login and a parent membership, so one sign-in shows
 *   every child of theirs at this school (FR-ACC-06). The app invitation is sent later.
 */

const OFFICE = ['admin', 'accountant'] as const;
const isOffice = (auth: Auth) => auth.roles.some((r) => r === 'admin' || r === 'accountant');

/** Today in India, as "YYYY-MM-DD". */
function todayIst(now = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

const maskAadhaar = (last4: string | null) => (last4 ? `XXXX XXXX ${last4}` : null);

type SensitiveInput = z.infer<typeof sensitiveFields>;
export type CreateStudent = z.infer<typeof createStudent>;

async function resolveYear(tx: Tx, yearId?: string) {
  const [year] = await tx
    .select()
    .from(academicYear)
    .where(yearId ? eq(academicYear.id, yearId) : eq(academicYear.isCurrent, true));
  if (!year) {
    throw badRequest(
      yearId ? 'That academic year was not found.' : 'Set up the current academic year first.',
    );
  }
  return year;
}

/** The class and section must exist, and the section must belong to that class and year. */
async function checkPlacement(
  tx: Tx,
  yearId: string,
  classId: string,
  sectionId: string | null | undefined,
) {
  const [cls] = await tx
    .select({ id: schoolClass.id })
    .from(schoolClass)
    .where(eq(schoolClass.id, classId));
  if (!cls) throw badRequest('That class was not found.');
  if (sectionId) {
    const [sec] = await tx
      .select({ yearId: section.academicYearId, classId: section.classId })
      .from(section)
      .where(eq(section.id, sectionId));
    if (!sec || sec.yearId !== yearId || sec.classId !== classId) {
      throw badRequest('That section is not part of this class for the year.');
    }
  }
}

/** Sections a teacher teaches: as class teacher or as a subject teacher. */
async function teacherSectionIds(tx: Tx, membershipId: string): Promise<string[]> {
  const rows = await tx
    .select({ id: section.id })
    .from(section)
    .where(eq(section.classTeacherMembershipId, membershipId))
    .union(
      tx
        .select({ id: sectionSubject.sectionId })
        .from(sectionSubject)
        .where(eq(sectionSubject.teacherMembershipId, membershipId)),
    );
  return rows.map((r) => r.id);
}

/** The student's open place this year or next (joining), else their latest one. */
async function latestEnrolment(tx: Tx, studentId: string) {
  const [row] = await tx
    .select({
      id: enrolment.id,
      academicYearId: enrolment.academicYearId,
      yearLabel: academicYear.label,
      classId: enrolment.classId,
      className: schoolClass.name,
      sectionId: enrolment.sectionId,
      sectionName: section.name,
      classTeacherMembershipId: section.classTeacherMembershipId,
      rollNo: enrolment.rollNo,
      fromDate: enrolment.fromDate,
      toDate: enrolment.toDate,
      status: enrolment.status,
    })
    .from(enrolment)
    .innerJoin(academicYear, eq(academicYear.id, enrolment.academicYearId))
    .innerJoin(schoolClass, eq(schoolClass.id, enrolment.classId))
    .leftJoin(section, eq(section.id, enrolment.sectionId))
    .where(eq(enrolment.studentId, studentId))
    .orderBy(
      sql`case when ${enrolment.status} = 'active' then 0 when ${enrolment.status} = 'joining' then 1 else 2 end`,
      sql`${enrolment.fromDate} desc`,
      sql`${enrolment.createdAt} desc`,
    )
    .limit(1);
  return row ?? null;
}

/** Is this caller the class teacher of the student's current section? */
function isClassTeacher(auth: Auth, place: { classTeacherMembershipId: string | null } | null) {
  return (
    auth.roles.includes('teacher') &&
    !!place &&
    place.classTeacherMembershipId === auth.membershipId
  );
}

async function assertCanSee(tx: Tx, auth: Auth, studentId: string) {
  const [row] = await tx.select({ id: student.id }).from(student).where(eq(student.id, studentId));
  if (!row) throw notFound('Student');
  if (isOffice(auth)) return;
  const mine = await teacherSectionIds(tx, auth.membershipId);
  const [open] = await tx
    .select({ id: enrolment.id })
    .from(enrolment)
    .where(
      and(
        eq(enrolment.studentId, studentId),
        inArray(enrolment.status, ['active', 'joining']),
        mine.length > 0 ? inArray(enrolment.sectionId, mine) : sql`false`,
      ),
    );
  if (!open) throw notFound('Student');
}

/** Give a parent login a parent membership here, keeping any staff roles they have. */
async function ensureParentMembership(tx: Tx, req: FastifyRequest, userId: string) {
  const [existing] = await tx
    .select()
    .from(schoolMembership)
    .where(eq(schoolMembership.userId, userId));
  if (!existing) {
    await tx.insert(schoolMembership).values({
      schoolId: authOf(req).schoolId,
      userId,
      roles: ['parent'],
      status: 'invited',
      invitedBy: authOf(req).userId,
      ...stamp(req, 'create'),
    });
    return;
  }
  if (existing.status === 'deactivated') {
    // A former staff member who is a parent here: parent access only, from now on.
    await tx
      .update(schoolMembership)
      .set({
        roles: ['parent'],
        status: 'invited',
        canApproveAdmissions: false,
        ...stamp(req, 'update'),
      })
      .where(eq(schoolMembership.id, existing.id));
  } else if (!existing.roles.includes('parent')) {
    await tx
      .update(schoolMembership)
      .set({ roles: [...existing.roles, 'parent'], ...stamp(req, 'update') })
      .where(eq(schoolMembership.id, existing.id));
  }
}

export async function studentRoutes(app: FastifyInstance): Promise<void> {
  const cipher = app.cipher;

  /** Sensitive columns from the form; Aadhaar is encrypted and only its last 4 kept plain. */
  function sensitiveColumns(input: SensitiveInput) {
    const { aadhaar, ...rest } = input;
    if (aadhaar === undefined) return rest;
    return {
      ...rest,
      aadhaarEncrypted: aadhaar ? cipher.encrypt(aadhaar) : null,
      aadhaarLast4: aadhaar ? aadhaar.slice(-4) : null,
    };
  }

  /** Find the parent by mobile at this school, or add them, and make sure they can sign in. */
  async function upsertGuardian(
    tx: Tx,
    req: FastifyRequest,
    input: z.infer<typeof guardianInput>,
    userId: string,
  ) {
    const [found] = await tx
      .select({ id: guardian.id, userId: guardian.userId })
      .from(guardian)
      .where(eq(guardian.mobile, input.mobile));
    let guardianId: string;
    if (found) {
      // A sibling's parent: the existing record is kept as the school entered it.
      guardianId = found.id;
      if (!found.userId) {
        await tx
          .update(guardian)
          .set({ userId, ...stamp(req, 'update') })
          .where(eq(guardian.id, found.id));
      }
    } else {
      const [created] = await tx
        .insert(guardian)
        .values({
          schoolId: authOf(req).schoolId,
          userId,
          name: input.name,
          mobile: input.mobile,
          email: input.email ?? null,
          qualification: input.qualification ?? null,
          occupation: input.occupation ?? null,
          aadhaarEncrypted: input.aadhaar ? cipher.encrypt(input.aadhaar) : null,
          aadhaarLast4: input.aadhaar ? input.aadhaar.slice(-4) : null,
          ...stamp(req, 'create'),
        })
        .returning({ id: guardian.id });
      guardianId = created!.id;
    }
    await ensureParentMembership(tx, req, userId);
    return guardianId;
  }

  /** The next free number when the school leaves admission number blank: highest number + 1. */
  async function nextAdmissionNo(tx: Tx) {
    const [row] = (await tx
      .select({
        max: sql<string | null>`max(${student.admissionNo}::bigint)::text`,
      })
      .from(student)
      .where(sql`${student.admissionNo} ~ '^[0-9]{1,15}$'`)) as [{ max: string | null }];
    return String(BigInt(row.max ?? '0') + 1n);
  }

  /** Save one new student with their place, parents and optional sensitive data. */
  async function insertStudent(
    tx: Tx,
    req: FastifyRequest,
    input: CreateStudent,
    logins: string[],
    year: typeof academicYear.$inferSelect,
  ): Promise<string> {
    const auth = authOf(req);
    // Joining = admitted for a later year than the current one (H2). A school setting up
    // before its current year starts still gets ordinary, active students.
    // A year not yet rolled over to is "joining" even if its first day has passed.
    if (year.status === 'closed') throw badRequest('That academic year has closed.');
    await assertStudentRoom(tx, auth.schoolId, 1);
    const joining = !year.isCurrent;
    const admittedOn = input.admittedOn ?? (joining ? year.startsOn : todayIst());
    const fromDate = admittedOn > year.startsOn ? admittedOn : year.startsOn;
    const {
      enrolment: place,
      guardians: parents,
      sensitive,
      health,
      admissionNo,
      enquiryChildId,
      ...fields
    } = input;

    const [s] = await tx
      .insert(student)
      .values({
        ...fields,
        schoolId: auth.schoolId,
        admissionNo: admissionNo ?? (await nextAdmissionNo(tx)),
        admittedOn,
        enquiryChildId: enquiryChildId ?? null,
        ...stamp(req, 'create'),
      })
      .returning({ id: student.id });
    const studentId = s!.id;
    if (enquiryChildId) await admitFromEnquiry(tx, req, enquiryChildId, studentId);

    await tx.insert(enrolment).values({
      schoolId: auth.schoolId,
      studentId,
      academicYearId: year.id,
      classId: place.classId,
      sectionId: place.sectionId ?? null,
      rollNo: place.rollNo ?? null,
      fromDate,
      status: joining ? 'joining' : 'active',
      ...stamp(req, 'create'),
    });
    // Dues from the class's published fee structure (FR-FEE-03).
    await createDuesForStudent(tx, {
      schoolId: auth.schoolId,
      studentId,
      academicYearId: year.id,
      classId: place.classId,
      joining,
      actorUserId: auth.userId,
      today: new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
    });

    if (sensitive || health) {
      await tx.insert(studentSensitive).values({
        schoolId: auth.schoolId,
        studentId,
        ...sensitiveColumns(sensitive ?? {}),
        ...(health
          ? {
              healthEncrypted: cipher.encrypt(health),
              hasHealthNotes: true,
              healthUpdatedBy: auth.userId,
              healthUpdatedAt: new Date(),
            }
          : {}),
        ...stamp(req, 'create'),
      });
    }

    const noPrimary = !parents.some((p) => p.isPrimary);
    for (const [i, p] of parents.entries()) {
      const guardianId = await upsertGuardian(tx, req, p, logins[i]!);
      await tx.insert(studentGuardian).values({
        schoolId: auth.schoolId,
        studentId,
        guardianId,
        relation: p.relation,
        isPrimary: p.isPrimary || (noPrimary && i === 0),
        receivesMessages: p.receivesMessages,
        ...stamp(req, 'create'),
      });
    }

    // Never put Aadhaar or health notes in the audit trail.
    await audit(tx, req, 'create', 'student', studentId, {
      admissionNo: admissionNo ?? null,
      name: [fields.firstName, fields.lastName].filter(Boolean).join(' '),
      classId: place.classId,
      sectionId: place.sectionId ?? null,
      joining,
    });
    return studentId;
  }

  async function profile(tx: Tx, req: FastifyRequest, id: string) {
    const auth = authOf(req);
    const [s] = await tx.select().from(student).where(eq(student.id, id));
    if (!s) throw notFound('Student');
    const place = await latestEnrolment(tx, id);
    const [sens] = await tx
      .select()
      .from(studentSensitive)
      .where(eq(studentSensitive.studentId, id));
    const office = isOffice(auth);
    const parents = await tx
      .select({
        id: guardian.id,
        relation: studentGuardian.relation,
        name: guardian.name,
        mobile: guardian.mobile,
        email: guardian.email,
        qualification: guardian.qualification,
        occupation: guardian.occupation,
        aadhaarLast4: guardian.aadhaarLast4,
        isPrimary: studentGuardian.isPrimary,
        receivesMessages: studentGuardian.receivesMessages,
        appStatus: schoolMembership.status,
      })
      .from(studentGuardian)
      .innerJoin(guardian, eq(guardian.id, studentGuardian.guardianId))
      .leftJoin(schoolMembership, eq(schoolMembership.userId, guardian.userId))
      .where(eq(studentGuardian.studentId, id))
      .orderBy(sql`${studentGuardian.isPrimary} desc`, asc(studentGuardian.relation));

    const { createdBy: _c, updatedBy: _u, ...core } = s;
    const canViewHealth = auth.roles.includes('admin') || isClassTeacher(auth, place);
    return {
      ...core,
      enrolment: place && { ...place, classTeacherMembershipId: undefined },
      guardians: parents.map(({ aadhaarLast4, ...p }) => ({
        ...p,
        ...(office ? { aadhaar: maskAadhaar(aadhaarLast4) } : {}),
      })),
      sensitive: office
        ? sens && {
            aadhaar: maskAadhaar(sens.aadhaarLast4),
            apaarId: sens.apaarId,
            pen: sens.pen,
            bloodGroup: sens.bloodGroup,
            religion: sens.religion,
            category: sens.category,
            previousSchool: sens.previousSchool,
            previousSchoolLocation: sens.previousSchoolLocation,
            previousClass: sens.previousClass,
            previousYear: sens.previousYear,
            previousResult: sens.previousResult,
          }
        : { bloodGroup: sens?.bloodGroup ?? null },
      hasHealthNotes: sens?.hasHealthNotes ?? false,
      canViewHealth,
    };
  }

  registerStudentImport(app, insertStudent);
  registerDocuments(app);

  /** Search and list (FR-STU-04): name (partial or misspelt), admission number or parent mobile. */
  app.get('/students', { preHandler: requireRole(STAFF) }, async (req) => {
    const query = listQuery.parse(req.query);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const filters = [sql`true`];
      if (!isOffice(auth)) {
        const mine = await teacherSectionIds(tx, auth.membershipId);
        if (mine.length === 0) return { students: [], total: 0 };
        filters.push(
          sql`e.section_id in (${sql.join(
            mine.map((m) => sql`${m}::uuid`),
            sql`, `,
          )})`,
        );
      }
      if (query.academicYearId) filters.push(sql`e.academic_year_id = ${query.academicYearId}`);
      if (query.classId) filters.push(sql`e.class_id = ${query.classId}`);
      if (query.sectionId) filters.push(sql`e.section_id = ${query.sectionId}`);
      if (query.status === 'active') filters.push(sql`s.status = 'active' and e.status = 'active'`);
      else if (query.status === 'joining')
        filters.push(sql`s.status = 'active' and e.status = 'joining'`);
      else if (query.status !== 'all') filters.push(sql`s.status = ${query.status}`);

      const nameExpr = sql`lower(s.first_name || ' ' || coalesce(s.last_name, ''))`;
      let rank = sql`0::real`;
      if (query.q) {
        const q = query.q.toLowerCase();
        const digits = q.replace(/\D/g, '');
        const byMobile =
          digits.length >= 4 && digits.length === q.replace(/\s/g, '').length
            ? sql`or exists (select 1 from student_guardian sg join guardian g on g.id = sg.guardian_id
                   where sg.student_id = s.id and g.mobile like ${'%' + digits + '%'})`
            : sql``;
        filters.push(sql`(
          ${nameExpr} like ${'%' + q + '%'}
          or ${nameExpr} % ${q}
          or lower(s.admission_no) like ${q + '%'}
          ${byMobile})`);
        rank = sql`similarity(${nameExpr}, ${q})`;
      }
      const where = sql.join(filters, sql` and `);

      // Each student once, on their open place (this year or joining), else their latest one.
      const from = sql`
        from student s
        left join lateral (
          select * from enrolment en where en.student_id = s.id
          ${query.academicYearId ? sql`and en.academic_year_id = ${query.academicYearId}` : sql``}
          order by case en.status when 'active' then 0 when 'joining' then 1 else 2 end,
                   en.from_date desc, en.created_at desc
          limit 1
        ) e on true
        left join class c on c.id = e.class_id
        left join section sec on sec.id = e.section_id
        left join lateral (
          select g.name, g.mobile from student_guardian sg join guardian g on g.id = sg.guardian_id
          where sg.student_id = s.id order by sg.is_primary desc, sg.created_at limit 1
        ) p on true
        where ${where}`;

      const rows = await tx.execute<{
        id: string;
        admission_no: string;
        first_name: string;
        last_name: string | null;
        gender: string | null;
        status: string;
        enrolment_status: string | null;
        class_id: string | null;
        class_name: string | null;
        section_id: string | null;
        section_name: string | null;
        roll_no: number | null;
        parent_name: string | null;
        parent_mobile: string | null;
      }>(sql`
        select s.id, s.admission_no, s.first_name, s.last_name, s.gender, s.status,
               e.status as enrolment_status, e.class_id, c.name as class_name,
               e.section_id, sec.name as section_name, e.roll_no,
               p.name as parent_name, p.mobile as parent_mobile
        ${from}
        order by ${rank} desc, c.sort_order nulls last, sec.name nulls last, e.roll_no nulls last,
                 lower(s.first_name), s.admission_no
        limit ${query.limit} offset ${query.offset}`);
      const [count] = (
        await tx.execute<{ total: number }>(sql`select count(*)::int as total ${from}`)
      ).rows;
      return {
        total: count?.total ?? 0,
        students: rows.rows.map((r) => ({
          id: r.id,
          admissionNo: r.admission_no,
          firstName: r.first_name,
          lastName: r.last_name,
          gender: r.gender,
          status: r.status,
          enrolmentStatus: r.enrolment_status,
          classId: r.class_id,
          className: r.class_name,
          sectionId: r.section_id,
          sectionName: r.section_name,
          rollNo: r.roll_no,
          parentName: r.parent_name,
          parentMobile: r.parent_mobile,
        })),
      };
    });
  });

  /** Suggest the next admission number for the add form. */
  app.get('/students/next-admission-no', { preHandler: requireRole(OFFICE) }, async (req) =>
    inSchool(app, req, async (tx) => ({ admissionNo: await nextAdmissionNo(tx) })),
  );

  app.post('/students', { preHandler: requireRole(OFFICE) }, async (req, reply) => {
    const input = createStudent.parse(req.body);
    const auth = authOf(req);
    if (input.health && !auth.roles.includes('admin')) {
      throw new AppError(
        403,
        'forbidden',
        'Only an Admin or the class teacher can add health notes.',
      );
    }
    const logins = await Promise.all(
      input.guardians.map((g) => loginFor(app, req, g.mobile, g.name)),
    );
    const created = await inSchool(app, req, async (tx) => {
      const year = await resolveYear(tx, input.enrolment.academicYearId);
      await checkPlacement(tx, year.id, input.enrolment.classId, input.enrolment.sectionId);
      const studentId = await insertStudent(tx, req, input, logins, year);
      return profile(tx, req, studentId);
    });
    return reply.code(201).send(created);
  });

  app.get('/students/:id', { preHandler: requireRole(STAFF) }, async (req) => {
    const { id } = idParam.parse(req.params);
    return inSchool(app, req, async (tx) => {
      await assertCanSee(tx, authOf(req), id);
      return profile(tx, req, id);
    });
  });

  app.patch('/students/:id', { preHandler: requireRole(OFFICE) }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { sensitive, ...fields } = updateStudent.parse(req.body);
    return inSchool(app, req, async (tx) => {
      const [s] = await tx.select({ id: student.id }).from(student).where(eq(student.id, id));
      if (!s) throw notFound('Student');
      if (Object.keys(fields).length > 0) {
        await tx
          .update(student)
          .set({ ...fields, ...stamp(req, 'update') })
          .where(eq(student.id, id));
      }
      if (sensitive && Object.keys(sensitive).length > 0) {
        const cols = sensitiveColumns(sensitive);
        await tx
          .insert(studentSensitive)
          .values({
            schoolId: authOf(req).schoolId,
            studentId: id,
            ...cols,
            ...stamp(req, 'create'),
          })
          .onConflictDoUpdate({
            target: studentSensitive.studentId,
            set: { ...cols, ...stamp(req, 'update') },
          });
      }
      const { aadhaar, ...loggable } = sensitive ?? {};
      await audit(tx, req, 'update', 'student', id, {
        ...fields,
        ...loggable,
        ...(aadhaar !== undefined ? { aadhaar: aadhaar ? 'changed' : 'removed' } : {}),
      });
      return profile(tx, req, id);
    });
  });

  /** Transferred or left (FR-STU-05): the open place closes; the record and history stay. */
  app.post('/students/:id/status', { preHandler: requireRole(ADMIN) }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = statusChange.parse(req.body);
    return inSchool(app, req, async (tx) => {
      const [s] = await tx
        .select({ status: student.status })
        .from(student)
        .where(eq(student.id, id));
      if (!s) throw notFound('Student');
      if (s.status !== 'active') throw badRequest('This student has already left.');
      await tx
        .update(student)
        .set({
          status: input.status,
          leftOn: input.leftOn,
          leftReason: input.leftReason ?? null,
          ...stamp(req, 'update'),
        })
        .where(eq(student.id, id));
      await tx
        .update(enrolment)
        .set({ status: 'left', toDate: input.leftOn, ...stamp(req, 'update') })
        .where(and(eq(enrolment.studentId, id), inArray(enrolment.status, ['active', 'joining'])));
      await audit(tx, req, 'update', 'student', id, input);
      return profile(tx, req, id);
    });
  });

  /** Move to another section or class during the year; the old place is kept as history. */
  app.post('/students/:id/move', { preHandler: requireRole(ADMIN) }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = moveSection.parse(req.body);
    return inSchool(app, req, async (tx) => {
      const place = await latestEnrolment(tx, id);
      if (!place || (place.status !== 'active' && place.status !== 'joining')) {
        throw badRequest('This student is not in a class now.');
      }
      await checkPlacement(tx, place.academicYearId, input.classId, input.sectionId);
      if (place.classId === input.classId && place.sectionId === input.sectionId) {
        throw badRequest('The student is already in that section.');
      }
      if (place.status === 'joining' || input.fromDate <= place.fromDate) {
        // Not started yet, or a correction from the first day: change the place itself.
        await tx
          .update(enrolment)
          .set({
            classId: input.classId,
            sectionId: input.sectionId,
            rollNo: input.rollNo ?? null,
            ...stamp(req, 'update'),
          })
          .where(eq(enrolment.id, place.id));
      } else {
        await tx
          .update(enrolment)
          .set({ status: 'moved', toDate: input.fromDate, ...stamp(req, 'update') })
          .where(eq(enrolment.id, place.id));
        await tx.insert(enrolment).values({
          schoolId: authOf(req).schoolId,
          studentId: id,
          academicYearId: place.academicYearId,
          classId: input.classId,
          sectionId: input.sectionId,
          rollNo: input.rollNo ?? null,
          fromDate: input.fromDate,
          status: 'active',
          ...stamp(req, 'create'),
        });
      }
      await audit(tx, req, 'update', 'enrolment', place.id, { movedTo: input });
      return profile(tx, req, id);
    });
  });

  /** Add or link another parent (siblings share the record by mobile). */
  app.post('/students/:id/guardians', { preHandler: requireRole(OFFICE) }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = guardianInput.parse(req.body);
    const userId = await loginFor(app, req, input.mobile, input.name);
    return inSchool(app, req, async (tx) => {
      const [s] = await tx.select({ id: student.id }).from(student).where(eq(student.id, id));
      if (!s) throw notFound('Student');
      const guardianId = await upsertGuardian(tx, req, input, userId);
      if (input.isPrimary) {
        await tx
          .update(studentGuardian)
          .set({ isPrimary: false, ...stamp(req, 'update') })
          .where(eq(studentGuardian.studentId, id));
      }
      await tx.insert(studentGuardian).values({
        schoolId: authOf(req).schoolId,
        studentId: id,
        guardianId,
        relation: input.relation,
        isPrimary: input.isPrimary,
        receivesMessages: input.receivesMessages,
        ...stamp(req, 'create'),
      });
      await audit(tx, req, 'create', 'student_guardian', guardianId, {
        studentId: id,
        relation: input.relation,
      });
      return profile(tx, req, id);
    });
  });

  /** Relation, main contact and the Messages on/off switch for one parent of one child. */
  app.patch(
    '/students/:id/guardians/:guardianId',
    { preHandler: requireRole(OFFICE) },
    async (req) => {
      const { id, guardianId } = linkParams.parse(req.params);
      const input = guardianLink.parse(req.body);
      return inSchool(app, req, async (tx) => {
        const link = await findLink(tx, id, guardianId);
        if (input.isPrimary === false && link.isPrimary) {
          throw badRequest('Choose another main contact instead.');
        }
        if (input.isPrimary) {
          await tx
            .update(studentGuardian)
            .set({ isPrimary: false, ...stamp(req, 'update') })
            .where(eq(studentGuardian.studentId, id));
        }
        await tx
          .update(studentGuardian)
          .set({ ...input, ...stamp(req, 'update') })
          .where(eq(studentGuardian.id, link.id));
        await audit(tx, req, 'update', 'student_guardian', link.id, input);
        return profile(tx, req, id);
      });
    },
  );

  /** Unlink a parent from a child. The child must keep one parent; the main contact moves on. */
  app.delete(
    '/students/:id/guardians/:guardianId',
    { preHandler: requireRole(OFFICE) },
    async (req) => {
      const { id, guardianId } = linkParams.parse(req.params);
      return inSchool(app, req, async (tx) => {
        const link = await findLink(tx, id, guardianId);
        const others = await tx
          .select({ id: studentGuardian.id })
          .from(studentGuardian)
          .where(and(eq(studentGuardian.studentId, id), sql`${studentGuardian.id} <> ${link.id}`))
          .orderBy(asc(studentGuardian.createdAt));
        if (others.length === 0)
          throw badRequest('A student needs at least one parent or guardian.');
        await tx.delete(studentGuardian).where(eq(studentGuardian.id, link.id));
        if (link.isPrimary) {
          await tx
            .update(studentGuardian)
            .set({ isPrimary: true, ...stamp(req, 'update') })
            .where(eq(studentGuardian.id, others[0]!.id));
        }
        await audit(tx, req, 'cancel', 'student_guardian', link.id, { studentId: id, guardianId });
        return profile(tx, req, id);
      });
    },
  );

  /** A parent's own details, shared by all their children here. Mobile is fixed: it is their login. */
  app.patch('/guardians/:id', { preHandler: requireRole(OFFICE) }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { aadhaar, ...fields } = guardianUpdate.parse(req.body);
    return inSchool(app, req, async (tx) => {
      const [g] = await tx.select({ id: guardian.id }).from(guardian).where(eq(guardian.id, id));
      if (!g) throw notFound('Parent');
      await tx
        .update(guardian)
        .set({
          ...fields,
          ...(aadhaar !== undefined
            ? {
                aadhaarEncrypted: aadhaar ? cipher.encrypt(aadhaar) : null,
                aadhaarLast4: aadhaar ? aadhaar.slice(-4) : null,
              }
            : {}),
          ...stamp(req, 'update'),
        })
        .where(eq(guardian.id, id));
      await audit(tx, req, 'update', 'guardian', id, {
        ...fields,
        ...(aadhaar !== undefined ? { aadhaar: aadhaar ? 'changed' : 'removed' } : {}),
      });
      const [row] = await tx
        .select({
          id: guardian.id,
          name: guardian.name,
          mobile: guardian.mobile,
          email: guardian.email,
        })
        .from(guardian)
        .where(eq(guardian.id, id));
      return row;
    });
  });

  /** Health notes (FR-STU-09): Admin and the class teacher only; every view is logged. */
  async function assertHealthAccess(tx: Tx, req: FastifyRequest, id: string) {
    const auth = authOf(req);
    await assertCanSee(tx, auth, id);
    if (auth.roles.includes('admin')) return;
    if (!isClassTeacher(auth, await latestEnrolment(tx, id))) {
      throw new AppError(
        403,
        'forbidden',
        'Only an Admin or the class teacher can see health notes.',
      );
    }
  }

  app.get(
    '/students/:id/health',
    { preHandler: requireRole(['admin', 'teacher']) },
    async (req) => {
      const { id } = idParam.parse(req.params);
      return inSchool(app, req, async (tx) => {
        await assertHealthAccess(tx, req, id);
        const [sens] = await tx
          .select({
            healthEncrypted: studentSensitive.healthEncrypted,
            healthUpdatedAt: studentSensitive.healthUpdatedAt,
          })
          .from(studentSensitive)
          .where(eq(studentSensitive.studentId, id));
        await audit(tx, req, 'view_health', 'student', id);
        return {
          notes: sens?.healthEncrypted ? cipher.decrypt(sens.healthEncrypted) : '',
          updatedAt: sens?.healthUpdatedAt ?? null,
        };
      });
    },
  );

  app.put(
    '/students/:id/health',
    { preHandler: requireRole(['admin', 'teacher']) },
    async (req) => {
      const { id } = idParam.parse(req.params);
      const { notes } = healthInput.parse(req.body);
      return inSchool(app, req, async (tx) => {
        await assertHealthAccess(tx, req, id);
        const auth = authOf(req);
        const cols = {
          healthEncrypted: notes ? cipher.encrypt(notes) : null,
          hasHealthNotes: notes.length > 0,
          healthUpdatedBy: auth.userId,
          healthUpdatedAt: new Date(),
        };
        await tx
          .insert(studentSensitive)
          .values({ schoolId: auth.schoolId, studentId: id, ...cols, ...stamp(req, 'create') })
          .onConflictDoUpdate({
            target: studentSensitive.studentId,
            set: { ...cols, ...stamp(req, 'update') },
          });
        await audit(tx, req, 'update', 'student', id, { health: notes ? 'changed' : 'removed' });
        return { notes, updatedAt: cols.healthUpdatedAt };
      });
    },
  );
}

const linkParams = idParam.extend({ guardianId: idParam.shape.id });

async function findLink(tx: Tx, studentId: string, guardianId: string) {
  const [link] = await tx
    .select({ id: studentGuardian.id, isPrimary: studentGuardian.isPrimary })
    .from(studentGuardian)
    .where(
      and(eq(studentGuardian.studentId, studentId), eq(studentGuardian.guardianId, guardianId)),
    );
  if (!link) throw notFound('That parent link');
  return link;
}
