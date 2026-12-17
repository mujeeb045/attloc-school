import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  and,
  auditLog,
  DATA_REQUEST_DAYS,
  dataRequest,
  DELETION_CANCEL_DAYS,
  desc,
  eq,
  eraseStudent,
  exportJob,
  guardian,
  inArray,
  removeFiles,
  school,
  sql,
  staffMember,
  student,
  studentGuardian,
  userAccount,
  withSchool,
  type Tx,
} from '@attloc/db';
import { authOf, requireRole, type Auth } from '../../auth.js';
import { audit, inSchool, stamp } from '../../context.js';
import { AppError, badRequest, notFound } from '../../errors.js';
import { buildXlsx } from '../../xlsx.js';
import { todayIst } from '../fees/util.js';
import { idParam } from '../setup/common.js';
import { buildSchoolExport } from './export.js';

/*
 * The school's own data (FR-DAT-01, 02, 04; FR-ACC-08):
 * - an Admin downloads all school data as one Excel file, any time and on every plan;
 * - parents ask the school to show, correct or erase their child's data; the school answers
 *   within 30 days, and an erasure keeps fee records under the admission number only;
 * - an Admin can ask Attloc to delete the school's account, and cancel within 7 days;
 * - Admins read the audit log (who did what, when).
 */

const ADMIN = { preHandler: requireRole(['admin']) };
const PARENT = { preHandler: requireRole(['parent']) };

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const requestKind = z.enum(['access', 'correction', 'erasure']);

async function requestList(tx: Tx, where?: ReturnType<typeof eq>) {
  return tx
    .select({
      id: dataRequest.id,
      kind: dataRequest.kind,
      channel: dataRequest.channel,
      status: dataRequest.status,
      details: dataRequest.details,
      response: dataRequest.response,
      dueOn: dataRequest.dueOn,
      createdAt: dataRequest.createdAt,
      completedAt: dataRequest.completedAt,
      studentId: dataRequest.subjectStudentId,
      admissionNo: student.admissionNo,
      studentName: sql<string>`${student.firstName} || coalesce(' ' || ${student.lastName}, '')`,
      studentStatus: student.status,
      erased: sql<boolean>`${student.erasedAt} is not null`,
      parentName: guardian.name,
      parentMobile: guardian.mobile,
    })
    .from(dataRequest)
    .leftJoin(student, eq(student.id, dataRequest.subjectStudentId))
    .leftJoin(guardian, eq(guardian.id, dataRequest.guardianId))
    .where(and(sql`${dataRequest.kind} <> 'school_deletion'`, where))
    .orderBy(
      sql`${dataRequest.status} = 'open' desc`,
      dataRequest.dueOn,
      desc(dataRequest.createdAt),
    );
}

/** The parent record (this login) linked to the child, or null. */
async function myGuardianFor(tx: Tx, auth: Auth, studentId: string) {
  const [g] = await tx
    .select({ id: guardian.id })
    .from(studentGuardian)
    .innerJoin(guardian, eq(guardian.id, studentGuardian.guardianId))
    .where(and(eq(guardian.userId, auth.userId), eq(studentGuardian.studentId, studentId)));
  return g ?? null;
}

async function openRequest(tx: Tx, id: string) {
  const [r] = await tx.select().from(dataRequest).where(eq(dataRequest.id, id)).for('update');
  if (!r || r.kind === 'school_deletion') throw notFound('Request not found.');
  if (r.status !== 'open') throw new AppError(409, 'not_open', 'This request is already closed.');
  return r;
}

export async function dataRoutes(app: FastifyInstance) {
  /* ---------- Full export (FR-DAT-01) ---------- */

  app.post('/data/export', ADMIN, async (req, reply) => {
    const input = z
      .object({
        includeHealth: z.boolean().default(false),
        includeSensitiveIds: z.boolean().default(false),
      })
      .parse(req.body ?? {});
    const auth = authOf(req);
    const { sheets, name } = await inSchool(app, req, async (tx) => {
      const built = await buildSchoolExport(tx, app.cipher, input);
      const rowCounts = Object.fromEntries(built.map((s) => [s.name, s.rows.length - 1]));
      const [job] = await tx
        .insert(exportJob)
        .values({ schoolId: auth.schoolId, requestedBy: auth.userId, ...input, rowCounts })
        .returning();
      await audit(tx, req, 'export', 'export_job', job!.id, { ...input, rowCounts });
      const [s] = await tx.select({ name: school.name }).from(school);
      return { sheets: built, name: s?.name ?? 'school' };
    });
    const file = buildXlsx(sheets);
    const slug = name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'school';
    return reply
      .header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('content-disposition', `attachment; filename="${slug}-data-${todayIst()}.xlsx"`)
      .header('cache-control', 'no-store')
      .send(file);
  });

  app.get('/data/exports', ADMIN, async (req) =>
    inSchool(app, req, async (tx) => ({
      exports: await tx
        .select({
          id: exportJob.id,
          createdAt: exportJob.createdAt,
          includeHealth: exportJob.includeHealth,
          includeSensitiveIds: exportJob.includeSensitiveIds,
          by: userAccount.displayName,
          byMobile: userAccount.mobile,
        })
        .from(exportJob)
        .leftJoin(userAccount, eq(userAccount.id, exportJob.requestedBy))
        .orderBy(desc(exportJob.createdAt))
        .limit(20),
    })),
  );

  /* ---------- Parents' requests (FR-DAT-04) ---------- */

  app.get('/data/requests', ADMIN, async (req) =>
    inSchool(app, req, async (tx) => ({ requests: await requestList(tx) })),
  );

  /** A request made on paper or by phone, recorded by the office. */
  app.post('/data/requests', ADMIN, async (req) => {
    const input = z
      .object({
        studentId: z.string().uuid(),
        kind: requestKind,
        details: z.string().trim().max(2000).optional(),
      })
      .parse(req.body);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const [s] = await tx.select().from(student).where(eq(student.id, input.studentId));
      if (!s) throw notFound('Student not found.');
      const [r] = await tx
        .insert(dataRequest)
        .values({
          schoolId: auth.schoolId,
          kind: input.kind,
          requestedBy: auth.userId,
          subjectStudentId: s.id,
          channel: 'office',
          details: input.details || null,
          dueOn: addDays(todayIst(), DATA_REQUEST_DAYS),
          ...stamp(req, 'create'),
        })
        .returning();
      await audit(tx, req, 'create', 'data_request', r!.id, { kind: r!.kind, channel: 'office' });
      return r;
    });
  });

  app.post('/data/requests/:id/done', ADMIN, async (req) => {
    const { id } = idParam.parse(req.params);
    const { response } = z
      .object({ response: z.string().trim().min(1, 'Say what was done.').max(2000) })
      .parse(req.body);
    return inSchool(app, req, async (tx) => {
      const r = await openRequest(tx, id);
      if (r.kind === 'erasure') {
        throw badRequest(
          'Use "Erase details" to complete an erasure, or decline it with a reason.',
        );
      }
      const [done] = await tx
        .update(dataRequest)
        .set({
          status: 'done',
          response,
          completedAt: new Date(),
          completedBy: authOf(req).userId,
          ...stamp(req, 'update'),
        })
        .where(eq(dataRequest.id, id))
        .returning();
      await audit(tx, req, 'update', 'data_request', id, { status: 'done' });
      return done;
    });
  });

  app.post('/data/requests/:id/decline', ADMIN, async (req) => {
    const { id } = idParam.parse(req.params);
    const { response } = z
      .object({ response: z.string().trim().min(1, 'Give the parent a reason.').max(2000) })
      .parse(req.body);
    return inSchool(app, req, async (tx) => {
      await openRequest(tx, id);
      const [done] = await tx
        .update(dataRequest)
        .set({
          status: 'declined',
          response,
          completedAt: new Date(),
          completedBy: authOf(req).userId,
          ...stamp(req, 'update'),
        })
        .where(eq(dataRequest.id, id))
        .returning();
      await audit(tx, req, 'reject', 'data_request', id, { response });
      return done;
    });
  });

  /**
   * Erase a student's personal details (and parents with no other child kept). Only once the
   * student has left: while a child studies, the school needs the record. The Admin types the
   * admission number to confirm, because this cannot be undone.
   */
  app.post('/data/requests/:id/erase', ADMIN, async (req) => {
    const { id } = idParam.parse(req.params);
    const { admissionNo } = z.object({ admissionNo: z.string().trim() }).parse(req.body);
    const result = await inSchool(app, req, async (tx) => {
      const r = await openRequest(tx, id);
      if (r.kind !== 'erasure' || !r.subjectStudentId) {
        throw badRequest('Only an erasure request erases details.');
      }
      const [s] = await tx.select().from(student).where(eq(student.id, r.subjectStudentId));
      if (!s) throw notFound('Student not found.');
      if (s.status === 'active') {
        throw new AppError(
          409,
          'still_studying',
          'This student is still studying here. Mark them as left first, or decline the request with a reason.',
        );
      }
      if (admissionNo !== s.admissionNo) {
        throw badRequest('Type the admission number to confirm.');
      }
      const erased = await eraseStudent(tx, s.schoolId, s.id);
      const [done] = await tx
        .update(dataRequest)
        .set({
          status: 'done',
          response:
            r.response ?? 'Personal details erased. Fee records are kept as the law requires.',
          completedAt: new Date(),
          completedBy: authOf(req).userId,
          erasedCounts: erased.counts,
          ...stamp(req, 'update'),
        })
        .where(eq(dataRequest.id, id))
        .returning();
      // Counts only: no names in the log of an erasure.
      await audit(tx, req, 'delete_request', 'student', s.id, { erased: erased.counts });
      return { done: done!, fileKeys: erased.fileKeys };
    });
    await removeFiles(app.fileStore, result.fileKeys, (e) => req.log.error(e, 'file removal'));
    return result.done;
  });

  /* Parent side: ask, and see the answers. */

  app.get('/parent/data-requests', PARENT, async (req) =>
    inSchool(app, req, async (tx) => ({
      requests: await requestList(tx, eq(dataRequest.requestedBy, authOf(req).userId)),
    })),
  );

  app.post('/parent/data-requests', PARENT, async (req) => {
    const input = z
      .object({
        studentId: z.string().uuid(),
        kind: requestKind,
        details: z.string().trim().max(2000).optional(),
      })
      .parse(req.body);
    if (input.kind === 'correction' && !input.details) {
      throw badRequest('Say what needs correcting.');
    }
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const g = await myGuardianFor(tx, auth, input.studentId);
      if (!g) throw notFound('Child not found.');
      const [existing] = await tx
        .select({ id: dataRequest.id })
        .from(dataRequest)
        .where(
          and(
            eq(dataRequest.subjectStudentId, input.studentId),
            eq(dataRequest.kind, input.kind),
            eq(dataRequest.status, 'open'),
            eq(dataRequest.requestedBy, auth.userId),
          ),
        );
      if (existing) {
        throw new AppError(
          409,
          'already_open',
          'You already have this request open with the school.',
        );
      }
      const [r] = await tx
        .insert(dataRequest)
        .values({
          schoolId: auth.schoolId,
          kind: input.kind,
          requestedBy: auth.userId,
          subjectStudentId: input.studentId,
          guardianId: g.id,
          channel: 'parent',
          details: input.details || null,
          dueOn: addDays(todayIst(), DATA_REQUEST_DAYS),
          ...stamp(req, 'create'),
        })
        .returning();
      await audit(tx, req, 'create', 'data_request', r!.id, { kind: r!.kind });
      return r;
    });
  });

  /* ---------- School account deletion (FR-DAT-02) ---------- */

  async function deletionOf(schoolId: string) {
    return withSchool(app.db, { schoolId }, async (tx) => {
      const [r] = await tx
        .select()
        .from(dataRequest)
        .where(and(eq(dataRequest.kind, 'school_deletion'), eq(dataRequest.status, 'open')));
      return r ?? null;
    });
  }

  app.get('/data/deletion', ADMIN, async (req) => ({
    request: await deletionOf(authOf(req).schoolId),
    cancelDays: DELETION_CANCEL_DAYS,
  }));

  app.post('/data/deletion', ADMIN, async (req) => {
    const { schoolName, reason } = z
      .object({ schoolName: z.string().trim(), reason: z.string().trim().max(1000).optional() })
      .parse(req.body);
    const auth = authOf(req);
    if (await deletionOf(auth.schoolId)) {
      throw new AppError(409, 'already_requested', 'Deletion is already requested.');
    }
    const [s] = await app.platformDb.select().from(school).where(eq(school.id, auth.schoolId));
    if (!s || s.name.trim().toLowerCase() !== schoolName.toLowerCase()) {
      throw badRequest("Type the school's name exactly to confirm.");
    }
    const r = await inSchool(app, req, async (tx) => {
      const [row] = await tx
        .insert(dataRequest)
        .values({
          schoolId: auth.schoolId,
          kind: 'school_deletion',
          requestedBy: auth.userId,
          channel: 'office',
          details: reason || null,
          dueOn: addDays(todayIst(), DELETION_CANCEL_DAYS),
          ...stamp(req, 'create'),
        })
        .returning();
      await audit(tx, req, 'delete_request', 'school', auth.schoolId, { dueOn: row!.dueOn });
      return row!;
    });
    await app.platformDb
      .update(school)
      .set({ status: 'deletion_requested', updatedAt: new Date() })
      .where(and(eq(school.id, auth.schoolId), eq(school.status, 'active')));
    return r;
  });

  app.post('/data/deletion/cancel', ADMIN, async (req) => {
    const auth = authOf(req);
    const r = await inSchool(app, req, async (tx) => {
      const [row] = await tx
        .update(dataRequest)
        .set({
          status: 'cancelled',
          completedAt: new Date(),
          completedBy: auth.userId,
          ...stamp(req, 'update'),
        })
        .where(and(eq(dataRequest.kind, 'school_deletion'), eq(dataRequest.status, 'open')))
        .returning();
      if (!row) throw notFound('No deletion request to cancel.');
      await audit(tx, req, 'cancel', 'school', auth.schoolId, { deletion: 'cancelled' });
      return row;
    });
    await app.platformDb
      .update(school)
      .set({ status: 'active', updatedAt: new Date() })
      .where(and(eq(school.id, auth.schoolId), eq(school.status, 'deletion_requested')));
    return r;
  });

  /* ---------- Audit log (FR-ACC-08) ---------- */

  app.get('/audit-log', ADMIN, async (req) => {
    const q = z
      .object({
        from: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        to: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        action: z.string().optional(),
        entity: z.string().optional(),
        page: z.coerce.number().int().min(1).max(1000).default(1),
      })
      .parse(req.query);
    const PAGE = 50;
    return inSchool(app, req, async (tx) => {
      const conds = [
        q.from
          ? sql`${auditLog.at} >= (${q.from}::date)::timestamp at time zone 'Asia/Kolkata'`
          : undefined,
        q.to
          ? sql`${auditLog.at} < ((${q.to}::date + 1)::timestamp at time zone 'Asia/Kolkata')`
          : undefined,
        q.action
          ? inArray(auditLog.action, q.action.split(',') as (typeof auditLog.$inferSelect.action)[])
          : undefined,
        q.entity ? eq(auditLog.entity, q.entity) : undefined,
      ];
      const rows = await tx
        .select({
          id: auditLog.id,
          at: auditLog.at,
          action: auditLog.action,
          entity: auditLog.entity,
          entityId: auditLog.entityId,
          changes: auditLog.changes,
          ip: auditLog.ip,
          actorName: sql<string | null>`coalesce(${staffMember.name}, ${userAccount.displayName})`,
          actorMobile: userAccount.mobile,
        })
        .from(auditLog)
        .leftJoin(userAccount, eq(userAccount.id, auditLog.actorUserId))
        .leftJoin(staffMember, eq(staffMember.userId, auditLog.actorUserId))
        .where(and(...conds))
        .orderBy(desc(auditLog.at))
        .limit(PAGE + 1)
        .offset((q.page - 1) * PAGE);
      return { entries: rows.slice(0, PAGE), more: rows.length > PAGE, page: q.page };
    });
  });
}
