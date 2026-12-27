import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  and,
  creditBalance,
  currentPlan,
  desc,
  enrolment,
  eq,
  guardian,
  inArray,
  isNotNull,
  message,
  notice,
  noticeRead,
  or,
  schoolClass,
  schoolMembership,
  section,
  sectionSubject,
  sql,
  student,
  studentGuardian,
  userAccount,
  type Tx,
} from '@attloc/db';
import { authOf, requireRole, type Auth } from '../../auth.js';
import { audit, inSchool, stamp } from '../../context.js';
import { AppError, badRequest, notFound } from '../../errors.js';
import { idParam, isoDate } from '../setup/common.js';
import { todayIst } from '../fees/util.js';
import { ownUpload, sendFile } from '../../uploads.js';

/*
 * Notices (FR-NOT-01, CHG-10). Admins post to the whole school, classes, sections, chosen
 * students, all staff or teachers; teachers post to parents of the sections they teach.
 * A message row is made per person reached (a parent of two children gets it once); it is
 * their inbox entry and the delivery report. Push goes out from the worker. Free on all plans.
 */

const STAFF_ROLES = requireRole(['admin', 'accountant', 'teacher']);
const ANYONE = requireRole(['admin', 'accountant', 'teacher', 'parent']);

const noticeInput = z
  .object({
    title: z.string().trim().min(3).max(120),
    body: z.string().trim().min(3).max(4000),
    audience: z.enum(['school', 'classes', 'sections', 'students', 'all_staff', 'teachers']),
    audienceIds: z.array(z.uuid()).max(500).default([]),
    expiresOn: isoDate.optional(),
    /** Urgent (Admin, Pro): any hour, and a WhatsApp or SMS copy if unread in 10 minutes. */
    urgent: z.boolean().default(false),
    /** Also send on WhatsApp now (Pro), one credit per parent. */
    whatsapp: z.boolean().default(false),
    /** A photo or PDF uploaded first through POST /uploads?kind=attachment. */
    attachmentFileId: z.uuid().optional(),
  })
  .refine(
    (v) => !['classes', 'sections', 'students'].includes(v.audience) || v.audienceIds.length > 0,
    { message: 'Choose who gets it.', path: ['audienceIds'] },
  )
  .refine((v) => !(v.urgent || v.whatsapp) || !['all_staff', 'teachers'].includes(v.audience), {
    message: 'Staff notices go in the app only.',
    path: ['audience'],
  });
type NoticeInput = z.infer<typeof noticeInput>;

/** Sections a teacher teaches (class teacher or subject teacher). */
async function teacherSections(tx: Tx, auth: Auth) {
  const rows = await tx
    .select({ id: section.id })
    .from(section)
    .leftJoin(sectionSubject, eq(sectionSubject.sectionId, section.id))
    .where(
      or(
        eq(section.classTeacherMembershipId, auth.membershipId),
        eq(sectionSubject.teacherMembershipId, auth.membershipId),
      ),
    );
  return [...new Set(rows.map((r) => r.id))];
}

interface Recipient {
  userId: string;
  studentId: string | null;
  guardianId: string | null;
}

/**
 * Paid options (CHG-05): urgent is for Admins; both need Pro, and WhatsApp needs a credit
 * for each parent it goes to. Returns what the review step shows.
 */
async function paidCheck(tx: Tx, auth: Auth, input: NoticeInput, list: Recipient[]) {
  const today = todayIst();
  const pro = (await currentPlan(tx, auth.schoolId, today)).isPro;
  const balance = await creditBalance(tx, auth.schoolId, today);
  const parents = list.filter((r) => r.guardianId).length;
  const whatsappCredits = input.whatsapp ? parents : 0;
  if ((input.urgent || input.whatsapp) && !pro) {
    throw new AppError(402, 'plan_limit', 'Urgent and WhatsApp messages are for Pro plans.');
  }
  if (input.urgent && !auth.roles.includes('admin')) {
    throw new AppError(403, 'forbidden', 'Only an Admin can send an urgent notice.');
  }
  return { pro, parents, whatsappCredits, credits: balance.total };
}

/** Everyone a notice reaches: one entry per person. */
async function recipients(tx: Tx, input: NoticeInput): Promise<Recipient[]> {
  if (input.audience === 'all_staff' || input.audience === 'teachers') {
    const rows = await tx
      .select({ userId: schoolMembership.userId })
      .from(schoolMembership)
      .where(
        and(
          sql`${schoolMembership.status} <> 'deactivated'`,
          input.audience === 'teachers'
            ? sql`'teacher' = any(${schoolMembership.roles})`
            : sql`${schoolMembership.roles} && array['admin','accountant','teacher']::member_role[]`,
        ),
      );
    return [...new Set(rows.map((r) => r.userId))].map((userId) => ({
      userId,
      studentId: null,
      guardianId: null,
    }));
  }
  const filter =
    input.audience === 'classes'
      ? inArray(enrolment.classId, input.audienceIds)
      : input.audience === 'sections'
        ? inArray(enrolment.sectionId, input.audienceIds)
        : input.audience === 'students'
          ? inArray(enrolment.studentId, input.audienceIds)
          : undefined;
  const rows = await tx
    .select({
      userId: guardian.userId,
      studentId: enrolment.studentId,
      guardianId: guardian.id,
    })
    .from(enrolment)
    .innerJoin(studentGuardian, eq(studentGuardian.studentId, enrolment.studentId))
    .innerJoin(guardian, eq(guardian.id, studentGuardian.guardianId))
    .where(
      and(
        eq(enrolment.status, 'active'),
        eq(studentGuardian.receivesMessages, true),
        isNotNull(guardian.userId),
        filter,
      ),
    );
  const seen = new Map<string, Recipient>();
  for (const r of rows) if (!seen.has(r.userId!)) seen.set(r.userId!, { ...r, userId: r.userId! });
  return [...seen.values()];
}

export function registerNotices(app: FastifyInstance) {
  /** Who a notice would reach, before sending (the review step). */
  app.post('/notices/preview', { preHandler: STAFF_ROLES }, async (req) => {
    const input = noticeInput.parse(req.body);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      await checkAllowed(tx, auth, input);
      const list = await recipients(tx, input);
      const paid = await paidCheck(tx, auth, input, list);
      return { people: list.length, ...paid };
    });
  });

  app.post('/notices', { preHandler: STAFF_ROLES }, async (req, reply) => {
    const input = noticeInput.parse(req.body);
    const auth = authOf(req);
    const out = await inSchool(app, req, async (tx) => {
      await checkAllowed(tx, auth, input);
      const list = await recipients(tx, input);
      if (list.length === 0) throw badRequest('Nobody would get this notice yet.');
      const paid = await paidCheck(tx, auth, input, list);
      if (paid.whatsappCredits > paid.credits) {
        throw new AppError(
          402,
          'no_credits',
          `WhatsApp to ${paid.parents} parents needs ${paid.whatsappCredits} credits and the school has ${paid.credits}. Buy a top-up in Settings > Plan and billing, or send in the app only.`,
        );
      }
      if (input.attachmentFileId) {
        await ownUpload(tx, auth, input.attachmentFileId, 'attachment');
      }
      const isAdmin = auth.roles.includes('admin');
      const [n] = await tx
        .insert(notice)
        .values({
          schoolId: auth.schoolId,
          title: input.title,
          body: input.body,
          audience: input.audience,
          audienceIds: input.audienceIds,
          expiresOn: input.expiresOn ?? null,
          postedBy: auth.userId,
          postedAs: isAdmin ? 'admin' : 'teacher',
          attachmentFileId: input.attachmentFileId ?? null,
          recipientCount: list.length,
          ...stamp(req, 'create'),
        })
        .returning();
      const staffNotice = input.audience === 'all_staff' || input.audience === 'teachers';
      for (let i = 0; i < list.length; i += 500) {
        await tx.insert(message).values(
          list.slice(i, i + 500).map((r) => ({
            schoolId: auth.schoolId,
            noticeId: n!.id,
            userId: r.userId,
            studentId: r.studentId,
            guardianId: r.guardianId,
            purpose: staffNotice
              ? ('staff_notice' as const)
              : input.urgent
                ? ('urgent' as const)
                : ('notice' as const),
            isUrgent: input.urgent,
            title: input.title,
            body: input.body.slice(0, 200),
            link: `/inbox/${n!.id}`,
          })),
        );
      }
      // WhatsApp copies go out from the worker, which checks each parent's choice and
      // takes the credits (skipped ones cost nothing).
      const parents = input.whatsapp ? list.filter((r) => r.guardianId) : [];
      for (let i = 0; i < parents.length; i += 500) {
        await tx.insert(message).values(
          parents.slice(i, i + 500).map((r) => ({
            schoolId: auth.schoolId,
            noticeId: n!.id,
            userId: r.userId,
            studentId: r.studentId,
            guardianId: r.guardianId,
            channel: 'whatsapp' as const,
            purpose: input.urgent ? ('urgent' as const) : ('notice' as const),
            isUrgent: input.urgent,
            title: input.title,
            body: input.body.slice(0, 900),
            link: `/inbox/${n!.id}`,
          })),
        );
      }
      await audit(tx, req, 'create', 'notice', n!.id, {
        audience: input.audience,
        urgent: input.urgent,
        whatsapp: input.whatsapp,
        recipients: list.length,
      });
      return n;
    });
    return reply.code(201).send(out);
  });

  /** Notices sent: all for Admins and Accountants, your own for teachers. */
  app.get('/notices', { preHandler: STAFF_ROLES }, async (req) => {
    const auth = authOf(req);
    const office = auth.roles.includes('admin') || auth.roles.includes('accountant');
    return inSchool(app, req, async (tx) => {
      const rows = await tx
        .select({
          id: notice.id,
          title: notice.title,
          audience: notice.audience,
          audienceIds: notice.audienceIds,
          publishedAt: notice.publishedAt,
          postedByName: userAccount.displayName,
          recipientCount: notice.recipientCount,
          readCount: sql<number>`(select count(*)::int from notice_read r where r.notice_id = ${notice.id})`,
          pushedCount: sql<number>`(select count(*)::int from message m where m.notice_id = ${notice.id} and m.channel = 'push' and m.status in ('sent','delivered'))`,
          noAppCount: sql<number>`(select count(*)::int from message m where m.notice_id = ${notice.id} and m.status = 'no_app')`,
          whatsappCount: sql<number>`(select count(*)::int from message m where m.notice_id = ${notice.id} and m.channel = 'whatsapp' and m.status in ('sent','delivered'))`,
          urgent: sql<boolean>`exists (select 1 from message m where m.notice_id = ${notice.id} and m.is_urgent)`,
        })
        .from(notice)
        .leftJoin(userAccount, eq(userAccount.id, notice.postedBy))
        .where(office ? undefined : eq(notice.postedBy, auth.userId))
        .orderBy(desc(notice.publishedAt))
        .limit(200);
      return { notices: rows };
    });
  });

  /** Delivery report: who got it, by which way, and who has read it. */
  app.get('/notices/:id/report', { preHandler: STAFF_ROLES }, async (req) => {
    const { id } = idParam.parse(req.params);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const [n] = await tx.select().from(notice).where(eq(notice.id, id));
      if (!n) throw notFound('Notice');
      const office = auth.roles.includes('admin') || auth.roles.includes('accountant');
      if (!office && n.postedBy !== auth.userId) {
        throw new AppError(403, 'forbidden', 'You can see reports of your own notices.');
      }
      const rows = await tx
        .select({
          name: userAccount.displayName,
          mobile: userAccount.mobile,
          studentName: sql<
            string | null
          >`trim(${student.firstName} || ' ' || coalesce(${student.lastName}, ''))`,
          channel: message.channel,
          status: message.status,
          error: message.error,
          readAt: noticeRead.readAt,
        })
        .from(message)
        .innerJoin(userAccount, eq(userAccount.id, message.userId))
        .leftJoin(student, eq(student.id, message.studentId))
        .leftJoin(
          noticeRead,
          and(eq(noticeRead.noticeId, message.noticeId), eq(noticeRead.userId, message.userId)),
        )
        .where(eq(message.noticeId, id))
        .orderBy(userAccount.displayName);
      return { notice: n, people: rows };
    });
  });

  /** A notice's attachment: for the office, the sender and everyone it was sent to. */
  app.get('/notices/:id/attachment', { preHandler: ANYONE }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const [n] = await tx.select().from(notice).where(eq(notice.id, id));
      if (!n) throw notFound('Notice');
      const office = auth.roles.includes('admin') || auth.roles.includes('accountant');
      if (!office && n.postedBy !== auth.userId) {
        const [m] = await tx
          .select({ id: message.id })
          .from(message)
          .where(and(eq(message.noticeId, id), eq(message.userId, auth.userId)))
          .limit(1);
        if (!m) throw new AppError(403, 'forbidden', 'This notice was not sent to you.');
      }
      return sendFile(app, tx, reply, n.attachmentFileId);
    });
  });

  /* ---- Inbox: for parents and staff alike ---- */

  app.get('/inbox', { preHandler: ANYONE }, async (req) => {
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const rows = await tx
        .select({
          id: message.id,
          noticeId: message.noticeId,
          purpose: message.purpose,
          title: message.title,
          body: sql<string>`coalesce(${notice.body}, ${message.body})`,
          createdAt: message.createdAt,
          postedByName: userAccount.displayName,
          hasAttachment: sql<boolean>`${notice.attachmentFileId} is not null`,
          read: sql<boolean>`(${noticeRead.id} is not null or ${message.readAt} is not null)`,
          studentName: sql<
            string | null
          >`case when ${message.studentId} is null then null else trim(${student.firstName} || ' ' || coalesce(${student.lastName}, '')) end`,
        })
        .from(message)
        .leftJoin(notice, eq(notice.id, message.noticeId))
        .leftJoin(userAccount, eq(userAccount.id, notice.postedBy))
        .leftJoin(student, eq(student.id, message.studentId))
        .leftJoin(
          noticeRead,
          and(eq(noticeRead.noticeId, message.noticeId), eq(noticeRead.userId, auth.userId)),
        )
        .where(
          and(
            eq(message.userId, auth.userId),
            eq(message.channel, 'push'),
            sql`(${notice.expiresOn} is null or ${notice.expiresOn} >= (now() at time zone 'Asia/Kolkata')::date)`,
          ),
        )
        .orderBy(desc(message.createdAt))
        .limit(200);
      return { items: rows, unread: rows.filter((r) => !r.read).length };
    });
  });

  app.post('/inbox/:id/read', { preHandler: ANYONE }, async (req) => {
    const { id } = idParam.parse(req.params);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const [m] = await tx
        .select()
        .from(message)
        .where(and(eq(message.id, id), eq(message.userId, auth.userId)));
      if (!m) throw notFound('Message');
      if (!m.readAt) {
        await tx.update(message).set({ readAt: new Date() }).where(eq(message.id, id));
      }
      if (m.noticeId) {
        await tx
          .insert(noticeRead)
          .values({ schoolId: auth.schoolId, noticeId: m.noticeId, userId: auth.userId })
          .onConflictDoNothing();
      }
      return { read: true };
    });
  });

  /** Classes and sections a caller can send to (for the write screen). */
  app.get('/notices/audiences', { preHandler: STAFF_ROLES }, async (req) => {
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const isAdmin = auth.roles.includes('admin');
      const mine = isAdmin ? null : await teacherSections(tx, auth);
      const sections = await tx
        .select({
          id: section.id,
          name: section.name,
          classId: section.classId,
          className: schoolClass.name,
        })
        .from(section)
        .innerJoin(schoolClass, eq(schoolClass.id, section.classId))
        .where(
          and(
            sql`${section.academicYearId} in (select id from academic_year where status = 'current' or (starts_on <= (now() at time zone 'Asia/Kolkata')::date and ends_on >= (now() at time zone 'Asia/Kolkata')::date))`,
            mine ? (mine.length ? inArray(section.id, mine) : sql`false`) : undefined,
          ),
        )
        .orderBy(schoolClass.sortOrder, section.name);
      return { canSendToSchool: isAdmin, canSendToStaff: isAdmin, sections };
    });
  });
}

/** Teachers send only to parents of the sections they teach; staff notices are Admin-only. */
async function checkAllowed(tx: Tx, auth: Auth, input: NoticeInput) {
  if (auth.roles.includes('admin')) return;
  if (!auth.roles.includes('teacher')) {
    throw new AppError(403, 'forbidden', 'Only Admins and teachers can post notices.');
  }
  if (input.audience !== 'sections' && input.audience !== 'students') {
    throw new AppError(403, 'forbidden', 'Teachers can send to their own sections only.');
  }
  const mine = await teacherSections(tx, auth);
  if (input.audience === 'sections') {
    if (input.audienceIds.some((s) => !mine.includes(s))) {
      throw new AppError(403, 'forbidden', 'Teachers can send to their own sections only.');
    }
    return;
  }
  const rows = await tx
    .select({ id: enrolment.studentId, sectionId: enrolment.sectionId })
    .from(enrolment)
    .where(and(inArray(enrolment.studentId, input.audienceIds), eq(enrolment.status, 'active')));
  if (rows.length < input.audienceIds.length || rows.some((r) => !mine.includes(r.sectionId!))) {
    throw new AppError(
      403,
      'forbidden',
      'Teachers can send to students of their own sections only.',
    );
  }
}
