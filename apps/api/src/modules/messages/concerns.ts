import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  and,
  asc,
  concern,
  concernMessage,
  concernSetting,
  desc,
  enrolment,
  eq,
  guardian,
  inArray,
  message,
  or,
  schoolClass,
  schoolMembership,
  section,
  sql,
  student,
  studentGuardian,
  userAccount,
  type Tx,
} from '@attloc/db';
import { authOf, requireRole, type Auth } from '../../auth.js';
import { audit, inSchool, stamp } from '../../context.js';
import { AppError, badRequest, notFound } from '../../errors.js';
import { idParam } from '../setup/common.js';
import { ownUpload, sendFile } from '../../uploads.js';

/*
 * Parent concerns (FR-NOT-12). A parent raises a concern about their child; it goes to the
 * class teacher. If no staff reply comes within the school's time (48 hours by default,
 * Sundays not counted), it escalates to the Admins. Staff reply, add notes only staff see,
 * and mark it in progress or resolved; a resolved concern closes itself after 7 days unless
 * the parent reopens it. Everyone involved gets an app notification; no credits.
 */

const ANYONE = requireRole(['admin', 'teacher', 'parent']);
const CATEGORIES = [
  'academics',
  'behaviour',
  'bullying',
  'health',
  'transport',
  'fees',
  'facilities',
  'other',
] as const;

/** Add hours, not counting Sundays (India time). */
export function dueAfter(from: Date, hours: number) {
  let t = from.getTime();
  let left = hours;
  while (left > 0) {
    const step = Math.min(left, 24);
    t += step * 3_600_000;
    const ist = new Date(t + 330 * 60_000);
    if (ist.getUTCDay() === 0) t += 24 * 3_600_000; // skip Sunday
    left -= step;
  }
  return new Date(t);
}

async function settingOf(tx: Tx) {
  const [s] = await tx.select().from(concernSetting);
  return {
    enabled: s?.enabled ?? true,
    escalateAfterHours: s?.escalateAfterHours ?? 48,
    closeAfterResolvedDays: s?.closeAfterResolvedDays ?? 7,
  };
}

async function isParentOf(tx: Tx, auth: Auth, studentId: string) {
  if (!auth.roles.includes('parent')) return false;
  const [row] = await tx
    .select({ id: studentGuardian.id })
    .from(studentGuardian)
    .innerJoin(guardian, eq(guardian.id, studentGuardian.guardianId))
    .where(and(eq(studentGuardian.studentId, studentId), eq(guardian.userId, auth.userId)));
  return !!row;
}

/** Push + inbox message to some people (no credits). */
export async function notifyUsers(
  tx: Tx,
  schoolId: string,
  userIds: (string | null | undefined)[],
  m: { title: string; body: string; link: string; studentId?: string },
) {
  const ids = [...new Set(userIds.filter((u): u is string => !!u))];
  if (ids.length === 0) return;
  await tx.insert(message).values(
    ids.map((userId) => ({
      schoolId,
      userId,
      studentId: m.studentId ?? null,
      purpose: 'alert' as const,
      title: m.title,
      body: m.body.slice(0, 300),
      link: m.link,
    })),
  );
}

async function adminUserIds(tx: Tx) {
  const rows = await tx
    .select({ userId: schoolMembership.userId })
    .from(schoolMembership)
    .where(
      and(eq(schoolMembership.status, 'active'), sql`'admin' = any(${schoolMembership.roles})`),
    );
  return rows.map((r) => r.userId);
}

async function userOfMembership(tx: Tx, membershipId: string | null) {
  if (!membershipId) return null;
  const [m] = await tx
    .select({ userId: schoolMembership.userId })
    .from(schoolMembership)
    .where(eq(schoolMembership.id, membershipId));
  return m?.userId ?? null;
}

/** What the caller may do with a concern. */
async function access(tx: Tx, auth: Auth, c: typeof concern.$inferSelect) {
  if (auth.roles.includes('admin')) return 'admin' as const;
  if (auth.roles.includes('teacher') && c.assignedToMembershipId === auth.membershipId) {
    return 'teacher' as const;
  }
  if (await isParentOf(tx, auth, c.studentId)) return 'parent' as const;
  return null;
}

const listColumns = {
  id: concern.id,
  studentId: concern.studentId,
  studentName: sql<string>`trim(${student.firstName} || ' ' || coalesce(${student.lastName}, ''))`,
  className: schoolClass.name,
  sectionName: section.name,
  category: concern.category,
  title: concern.title,
  status: concern.status,
  raisedByName: userAccount.displayName,
  createdAt: concern.createdAt,
  replyDueAt: concern.replyDueAt,
  firstReplyAt: concern.firstReplyAt,
  escalatedAt: concern.escalatedAt,
  resolvedAt: concern.resolvedAt,
  updatedAt: concern.updatedAt,
};

function listQuery(tx: Tx) {
  return tx
    .select(listColumns)
    .from(concern)
    .innerJoin(student, eq(student.id, concern.studentId))
    .innerJoin(userAccount, eq(userAccount.id, concern.raisedByUserId))
    .leftJoin(enrolment, and(eq(enrolment.studentId, student.id), eq(enrolment.status, 'active')))
    .leftJoin(schoolClass, eq(schoolClass.id, enrolment.classId))
    .leftJoin(section, eq(section.id, enrolment.sectionId));
}

export function registerConcerns(app: FastifyInstance) {
  app.post('/concerns', { preHandler: requireRole(['parent']) }, async (req, reply) => {
    const input = z
      .object({
        studentId: z.uuid(),
        category: z.enum(CATEGORIES),
        title: z.string().trim().min(3).max(120),
        description: z.string().trim().min(10).max(3000),
        /** Optional photo, uploaded first through POST /uploads?kind=photo. */
        photoFileId: z.uuid().optional(),
      })
      .parse(req.body);
    const auth = authOf(req);
    const out = await inSchool(app, req, async (tx) => {
      const s = await settingOf(tx);
      if (!s.enabled) throw badRequest('The school does not take concerns in the app.');
      if (!(await isParentOf(tx, auth, input.studentId))) {
        throw new AppError(403, 'forbidden', 'You can raise a concern only about your own child.');
      }
      if (input.photoFileId) await ownUpload(tx, auth, input.photoFileId, 'photo');
      const [place] = await tx
        .select({ t: section.classTeacherMembershipId, first: student.firstName })
        .from(enrolment)
        .innerJoin(student, eq(student.id, enrolment.studentId))
        .leftJoin(section, eq(section.id, enrolment.sectionId))
        .where(and(eq(enrolment.studentId, input.studentId), eq(enrolment.status, 'active')));
      const now = new Date();
      const [c] = await tx
        .insert(concern)
        .values({
          schoolId: auth.schoolId,
          studentId: input.studentId,
          raisedByUserId: auth.userId,
          category: input.category,
          title: input.title,
          description: input.description,
          photoFileId: input.photoFileId ?? null,
          assignedToMembershipId: place?.t ?? null,
          replyDueAt: dueAfter(now, s.escalateAfterHours),
          ...stamp(req, 'create'),
        })
        .returning();
      // With no class teacher, the Admins get it straight away.
      const to = place?.t ? [await userOfMembership(tx, place.t)] : await adminUserIds(tx);
      await notifyUsers(tx, auth.schoolId, to, {
        title: `New concern about ${place?.first ?? 'a student'}`,
        body: input.title,
        link: `/concerns/${c!.id}`,
        studentId: input.studentId,
      });
      await audit(tx, req, 'create', 'concern', c!.id, { category: input.category });
      return c;
    });
    return reply.code(201).send(out);
  });

  /** Parents see their children's; class teachers those given to them; Admins all. */
  app.get('/concerns', { preHandler: ANYONE }, async (req) => {
    const q = z
      .object({
        status: z
          .enum(['open', 'in_progress', 'resolved', 'closed', 'active', 'all'])
          .default('active'),
      })
      .parse(req.query);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      let scope;
      if (auth.roles.includes('admin')) scope = undefined;
      else {
        const parts = [];
        if (auth.roles.includes('teacher')) {
          parts.push(eq(concern.assignedToMembershipId, auth.membershipId));
        }
        if (auth.roles.includes('parent')) {
          const kids = await tx
            .select({ id: studentGuardian.studentId })
            .from(studentGuardian)
            .innerJoin(guardian, eq(guardian.id, studentGuardian.guardianId))
            .where(eq(guardian.userId, auth.userId));
          if (kids.length)
            parts.push(
              inArray(
                concern.studentId,
                kids.map((k) => k.id),
              ),
            );
        }
        if (parts.length === 0) return { concerns: [] };
        scope = or(...parts);
      }
      const statusFilter =
        q.status === 'all'
          ? undefined
          : q.status === 'active'
            ? inArray(concern.status, ['open', 'in_progress', 'resolved'])
            : eq(concern.status, q.status);
      const rows = await listQuery(tx)
        .where(and(scope, statusFilter))
        .orderBy(desc(concern.updatedAt))
        .limit(300);
      return { concerns: rows };
    });
  });

  app.get('/concerns/:id', { preHandler: ANYONE }, async (req) => {
    const { id } = idParam.parse(req.params);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const [c] = await tx.select().from(concern).where(eq(concern.id, id));
      if (!c) throw notFound('Concern');
      const who = await access(tx, auth, c);
      if (!who) throw new AppError(403, 'forbidden', 'You cannot see this concern.');
      const [row] = await listQuery(tx).where(eq(concern.id, id));
      const thread = await tx
        .select({
          id: concernMessage.id,
          authorRole: concernMessage.authorRole,
          authorName: userAccount.displayName,
          body: concernMessage.body,
          isInternalNote: concernMessage.isInternalNote,
          createdAt: concernMessage.createdAt,
        })
        .from(concernMessage)
        .leftJoin(userAccount, eq(userAccount.id, concernMessage.authorUserId))
        .where(
          and(
            eq(concernMessage.concernId, id),
            who === 'parent' ? eq(concernMessage.isInternalNote, false) : undefined,
          ),
        )
        .orderBy(asc(concernMessage.createdAt));
      return {
        ...row,
        description: c.description,
        hasPhoto: c.photoFileId !== null,
        youAre: who,
        messages: thread,
      };
    });
  });

  app.get('/concerns/:id/photo', { preHandler: ANYONE }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const [c] = await tx.select().from(concern).where(eq(concern.id, id));
      if (!c) throw notFound('Concern');
      if (!(await access(tx, auth, c))) {
        throw new AppError(403, 'forbidden', 'You cannot see this concern.');
      }
      return sendFile(app, tx, reply, c.photoFileId);
    });
  });

  app.post('/concerns/:id/messages', { preHandler: ANYONE }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const input = z
      .object({ body: z.string().trim().min(1).max(3000), internal: z.boolean().default(false) })
      .parse(req.body);
    const auth = authOf(req);
    await inSchool(app, req, async (tx) => {
      const [c] = await tx.select().from(concern).where(eq(concern.id, id)).for('update');
      if (!c) throw notFound('Concern');
      const who = await access(tx, auth, c);
      if (!who) throw new AppError(403, 'forbidden', 'You cannot reply to this concern.');
      if (c.status === 'closed') throw badRequest('This concern is closed.');
      if (who === 'parent' && input.internal) throw badRequest('Parents cannot add staff notes.');
      await tx.insert(concernMessage).values({
        schoolId: auth.schoolId,
        concernId: id,
        authorUserId: auth.userId,
        authorRole: who,
        body: input.body,
        isInternalNote: input.internal,
      });
      const staffReply = who !== 'parent' && !input.internal;
      await tx
        .update(concern)
        .set({
          ...(staffReply && !c.firstReplyAt ? { firstReplyAt: new Date() } : {}),
          ...(staffReply && c.status === 'open' ? { status: 'in_progress' as const } : {}),
          ...stamp(req, 'update'),
        })
        .where(eq(concern.id, id));
      if (input.internal) return;
      const to =
        who === 'parent'
          ? [
              await userOfMembership(tx, c.assignedToMembershipId),
              ...(c.escalatedAt || !c.assignedToMembershipId ? await adminUserIds(tx) : []),
            ]
          : [c.raisedByUserId];
      await notifyUsers(tx, auth.schoolId, to, {
        title: who === 'parent' ? `Reply from parent: ${c.title}` : `School replied: ${c.title}`,
        body: input.body,
        link: `/concerns/${id}`,
        studentId: c.studentId,
      });
    });
    return reply.code(201).send({ ok: true });
  });

  /** Staff: in progress or resolved (or closed). Parent: close, or reopen a resolved one. */
  app.post('/concerns/:id/status', { preHandler: ANYONE }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = z
      .object({ status: z.enum(['open', 'in_progress', 'resolved', 'closed']) })
      .parse(req.body);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const [c] = await tx.select().from(concern).where(eq(concern.id, id)).for('update');
      if (!c) throw notFound('Concern');
      const who = await access(tx, auth, c);
      if (!who) throw new AppError(403, 'forbidden', 'You cannot change this concern.');
      if (c.status === 'closed') throw badRequest('This concern is closed.');
      if (who === 'parent' && !['open', 'closed'].includes(input.status)) {
        throw badRequest('Parents can close a concern or reopen a resolved one.');
      }
      if (input.status === 'open' && (who !== 'parent' || c.status !== 'resolved')) {
        throw badRequest('Only a resolved concern can be reopened, by the parent.');
      }
      const now = new Date();
      const s = await settingOf(tx);
      await tx
        .update(concern)
        .set({
          status: input.status,
          ...(input.status === 'resolved' ? { resolvedAt: now } : {}),
          ...(input.status === 'closed' ? { closedAt: now } : {}),
          ...(input.status === 'open'
            ? {
                resolvedAt: null,
                reopenedCount: c.reopenedCount + 1,
                replyDueAt: dueAfter(now, s.escalateAfterHours),
                firstReplyAt: null,
              }
            : {}),
          ...stamp(req, 'update'),
        })
        .where(eq(concern.id, id));
      const LABEL = {
        open: 'Reopened by the parent',
        in_progress: 'Marked in progress',
        resolved: 'Marked resolved',
        closed: 'Closed',
      };
      await tx.insert(concernMessage).values({
        schoolId: auth.schoolId,
        concernId: id,
        authorUserId: auth.userId,
        authorRole: 'system',
        body: LABEL[input.status],
      });
      const to =
        who === 'parent'
          ? [await userOfMembership(tx, c.assignedToMembershipId)]
          : [c.raisedByUserId];
      if (input.status === 'resolved' || who === 'parent') {
        await notifyUsers(tx, auth.schoolId, to, {
          title: `${LABEL[input.status]}: ${c.title}`,
          body:
            input.status === 'resolved'
              ? `The school marked your concern resolved. It closes in ${s.closeAfterResolvedDays} days unless you reopen it.`
              : LABEL[input.status],
          link: `/concerns/${id}`,
          studentId: c.studentId,
        });
      }
      await audit(tx, req, 'update', 'concern', id, { status: input.status });
      return { id, status: input.status };
    });
  });
}
