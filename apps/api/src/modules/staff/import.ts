import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { and, eq, inArray, staffMember, type Tx } from '@attloc/db';
import { mobileSchema, parseLooseDate } from '@attloc/shared';
import { ADMIN, requireRole } from '../../auth.js';
import { audit, inSchool } from '../../context.js';
import { loginsFor } from '../../logins.js';
import { addStaff, createStaff } from './routes.js';

/*
 * Staff import from Excel (CHG-06, FR-ACC-05), the same flow as students: the browser maps
 * the columns, the API checks every row and saves all or none. A blank role means a
 * record-only staff member (drivers, ayahs) who never signs in.
 */

export const STAFF_IMPORT_FIELDS = ['name', 'mobile', 'jobTitle', 'role', 'dateOfJoining'] as const;

const importBody = z.object({
  rows: z
    .array(
      z.object({
        row: z.number().int().positive(),
        values: z.partialRecord(z.enum(STAFF_IMPORT_FIELDS), z.string().max(200).nullable()),
      }),
    )
    .min(1, 'The file has no rows')
    .max(500, 'Import up to 500 staff at a time'),
});

type Role = 'admin' | 'accountant' | 'teacher';

function parseRoles(raw: string): Role[] | null {
  const parts = raw
    .toLowerCase()
    .split(/[+,&/]|\band\b/)
    .map((p) => p.trim())
    .filter(Boolean);
  const roles = new Set<Role>();
  for (const p of parts) {
    if (['teacher', 'teaching', 'class teacher', 'subject teacher'].includes(p))
      roles.add('teacher');
    else if (['accountant', 'accounts', 'fee clerk'].includes(p)) roles.add('accountant');
    else if (['admin', 'administrator', 'office admin'].includes(p)) roles.add('admin');
    else if (['none', 'no login', '-'].includes(p)) continue;
    else return null;
  }
  return [...roles];
}

export function registerStaffImport(app: FastifyInstance) {
  async function run(req: FastifyRequest, commit: boolean) {
    const body = importBody.parse(req.body);

    const checked = body.rows.map((r) => {
      const v = (f: (typeof STAFF_IMPORT_FIELDS)[number]) => r.values[f]?.trim() || undefined;
      const problems: string[] = [];
      let roles: Role[] = [];
      if (v('role')) {
        const parsed = parseRoles(v('role')!);
        if (parsed) roles = parsed;
        else problems.push(`Role "${v('role')}" is not Admin, Accountant or Teacher`);
      }
      let mobile: string | undefined;
      if (v('mobile')) {
        const m = mobileSchema.safeParse(v('mobile'));
        if (m.success) mobile = m.data;
        else problems.push(`Mobile "${v('mobile')}" is not a 10-digit number`);
      }
      let dateOfJoining: string | undefined;
      if (v('dateOfJoining')) {
        dateOfJoining = parseLooseDate(v('dateOfJoining')!) ?? undefined;
        if (!dateOfJoining) problems.push(`Joining date "${v('dateOfJoining')}" is not a date`);
      }
      const parsed = createStaff.safeParse({
        name: v('name'),
        mobile,
        jobTitle: v('jobTitle'),
        dateOfJoining,
        roles,
      });
      if (!parsed.success && problems.length === 0) {
        problems.push(...parsed.error.issues.map((i) => i.message));
      }
      return { row: r.row, input: parsed.success ? parsed.data : undefined, problems };
    });

    // A mobile already on the staff list, or twice in the file.
    const mobiles = checked.flatMap((c) => (c.input?.mobile ? [c.input.mobile] : []));
    const onList = new Set(
      mobiles.length
        ? (
            await inSchool(app, req, (tx: Tx) =>
              tx
                .select({ mobile: staffMember.mobile })
                .from(staffMember)
                .where(and(inArray(staffMember.mobile, mobiles), eq(staffMember.status, 'active'))),
            )
          ).map((r) => r.mobile)
        : [],
    );
    const seen = new Set<string>();
    for (const c of checked) {
      const m = c.input?.mobile;
      if (!m) continue;
      if (onList.has(m)) c.problems.push(`${m} is already on the staff list`);
      else if (seen.has(m)) c.problems.push(`${m} is in the file twice`);
      seen.add(m);
    }

    const errors = checked
      .filter((c) => c.problems.length > 0)
      .map((c) => ({ row: c.row, messages: c.problems }));
    const ready = checked.filter((c) => c.problems.length === 0 && c.input);
    const summary = {
      total: body.rows.length,
      valid: ready.length,
      withLogin: ready.filter((c) => c.input!.roles.length > 0).length,
      errors: errors.slice(0, 200),
      errorCount: errors.length,
      imported: 0,
    };
    if (!commit || errors.length > 0) return summary;

    const logins = await loginsFor(
      app,
      req,
      ready
        .filter((c) => c.input!.roles.length > 0)
        .map((c) => ({ mobile: c.input!.mobile!, name: c.input!.name })),
    );
    await inSchool(app, req, async (tx) => {
      for (const c of ready) {
        const input = c.input!;
        await addStaff(tx, req, input, input.roles.length > 0 ? logins.get(input.mobile!)! : null);
      }
      await audit(tx, req, 'create', 'staff_import', req.auth!.schoolId, { staff: ready.length });
    });
    return { ...summary, imported: ready.length };
  }

  app.post('/staff/import/check', { preHandler: requireRole(ADMIN) }, (req) => run(req, false));
  app.post('/staff/import', { preHandler: requireRole(ADMIN) }, (req) => run(req, true));
}
