import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  and,
  attendanceChange,
  attendanceDay,
  attendanceMark,
  desc,
  enrolment,
  eq,
  gte,
  guardian,
  inArray,
  lte,
  schoolClass,
  section,
  sql,
  student,
  studentGuardian,
  studentLeaveRequest,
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
 * Student leave requests (FR-ATT-07). A parent applies for their own child; the class
 * teacher or an Admin approves or rejects. Staff who can decide may also record a leave a
 * parent asked for by phone, which is approved at once. Approved days show as Leave when
 * attendance is marked, and days already marked are updated (absent becomes leave).
 */

const ANYONE = requireRole(['admin', 'accountant', 'teacher', 'parent']);

const applyInput = z
  .object({
    fromDate: isoDate,
    toDate: isoDate.optional(),
    dayPart: z.enum(['full', 'first_half', 'second_half']).default('full'),
    reason: z.string().trim().min(3).max(300),
    /** Photo of a note or a doctor's letter, uploaded first (POST /uploads?kind=leave_document). */
    attachmentFileId: z.uuid().optional(),
  })
  .refine((v) => !v.toDate || v.toDate >= v.fromDate, {
    message: 'The last day is before the first day.',
    path: ['toDate'],
  })
  .refine((v) => v.dayPart === 'full' || !v.toDate || v.toDate === v.fromDate, {
    message: 'A half-day leave is for one day only.',
    path: ['dayPart'],
  });

const addDays = (d: string, n: number) =>
  new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The student's current section and its class teacher. */
async function placeOf(tx: Tx, studentId: string) {
  const [p] = await tx
    .select({
      sectionId: enrolment.sectionId,
      sectionName: section.name,
      className: schoolClass.name,
      classTeacherMembershipId: section.classTeacherMembershipId,
    })
    .from(enrolment)
    .innerJoin(schoolClass, eq(schoolClass.id, enrolment.classId))
    .leftJoin(section, eq(section.id, enrolment.sectionId))
    .where(and(eq(enrolment.studentId, studentId), eq(enrolment.status, 'active')))
    .limit(1);
  return p ?? null;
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

const canDecide = (auth: Auth, place: { classTeacherMembershipId: string | null } | null) =>
  auth.roles.includes('admin') ||
  (auth.roles.includes('teacher') &&
    !!place &&
    place.classTeacherMembershipId === auth.membershipId);

/** Bring a day's counts in line with its marks. */
async function recount(tx: Tx, dayId: string, sectionId: string, onDate: string) {
  const marks = await tx
    .select()
    .from(attendanceMark)
    .where(eq(attendanceMark.attendanceDayId, dayId));
  const [{ n }] = (await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(enrolment)
    .where(
      and(
        eq(enrolment.sectionId, sectionId),
        lte(enrolment.fromDate, onDate),
        sql`(${enrolment.status} = 'active' or ${enrolment.toDate} >= ${onDate}::date)`,
      ),
    )) as [{ n: number }];
  const c = (s: string) => marks.filter((m) => m.status === s).length;
  const leave = c('leave') + c('half_day_leave');
  await tx
    .update(attendanceDay)
    .set({
      absentCount: c('absent'),
      lateCount: c('late'),
      leaveCount: leave,
      presentCount: n - c('absent') - leave,
    })
    .where(eq(attendanceDay.id, dayId));
}

/** Write Leave marks on days already marked in the leave's range. */
async function applyToMarkedDays(tx: Tx, auth: Auth, r: typeof studentLeaveRequest.$inferSelect) {
  const place = await placeOf(tx, r.studentId);
  if (!place?.sectionId) return;
  const days = await tx
    .select()
    .from(attendanceDay)
    .where(
      and(
        eq(attendanceDay.sectionId, place.sectionId),
        gte(attendanceDay.onDate, r.fromDate),
        lte(attendanceDay.onDate, r.toDate),
      ),
    );
  const status = r.dayPart === 'full' ? 'leave' : 'half_day_leave';
  for (const d of days) {
    const [m] = await tx
      .select()
      .from(attendanceMark)
      .where(
        and(eq(attendanceMark.attendanceDayId, d.id), eq(attendanceMark.studentId, r.studentId)),
      );
    if (m && m.status !== 'absent') continue; // already late, or already leave
    if (m) {
      await tx
        .update(attendanceMark)
        .set({ status, dayPart: r.dayPart, leaveRequestId: r.id, updatedBy: auth.userId })
        .where(eq(attendanceMark.id, m.id));
    } else {
      await tx.insert(attendanceMark).values({
        schoolId: r.schoolId,
        attendanceDayId: d.id,
        studentId: r.studentId,
        status,
        dayPart: r.dayPart,
        leaveRequestId: r.id,
        createdBy: auth.userId,
        updatedBy: auth.userId,
      });
    }
    await tx.insert(attendanceChange).values({
      schoolId: r.schoolId,
      kind: 'student',
      attendanceDayId: d.id,
      personId: r.studentId,
      oldStatus: m?.status ?? 'present',
      newStatus: status,
      reason: 'Leave approved',
      changedBy: auth.userId,
    });
    await recount(tx, d.id, d.sectionId, d.onDate);
  }
}

/** Take back the Leave marks an approved request made (when it is cancelled). */
async function removeFromMarkedDays(tx: Tx, auth: Auth, requestId: string) {
  const marks = await tx
    .select({ mark: attendanceMark, day: attendanceDay })
    .from(attendanceMark)
    .innerJoin(attendanceDay, eq(attendanceDay.id, attendanceMark.attendanceDayId))
    .where(eq(attendanceMark.leaveRequestId, requestId));
  for (const { mark, day } of marks) {
    await tx.delete(attendanceMark).where(eq(attendanceMark.id, mark.id));
    await tx.insert(attendanceChange).values({
      schoolId: mark.schoolId,
      kind: 'student',
      attendanceDayId: day.id,
      personId: mark.studentId,
      oldStatus: mark.status,
      newStatus: 'present',
      reason: 'Leave cancelled',
      changedBy: auth.userId,
    });
    await recount(tx, day.id, day.sectionId, day.onDate);
  }
}

async function requestRows(tx: Tx, where: ReturnType<typeof and>) {
  return tx
    .select({
      id: studentLeaveRequest.id,
      studentId: studentLeaveRequest.studentId,
      studentName: sql<string>`trim(${student.firstName} || ' ' || coalesce(${student.lastName}, ''))`,
      fromDate: studentLeaveRequest.fromDate,
      toDate: studentLeaveRequest.toDate,
      dayPart: studentLeaveRequest.dayPart,
      reason: studentLeaveRequest.reason,
      hasAttachment: sql<boolean>`${studentLeaveRequest.attachmentFileId} is not null`,
      status: studentLeaveRequest.status,
      appliedVia: studentLeaveRequest.appliedVia,
      appliedByName: userAccount.displayName,
      decisionNote: studentLeaveRequest.decisionNote,
      decidedAt: studentLeaveRequest.decidedAt,
      createdAt: studentLeaveRequest.createdAt,
      className: schoolClass.name,
      sectionName: section.name,
    })
    .from(studentLeaveRequest)
    .innerJoin(student, eq(student.id, studentLeaveRequest.studentId))
    .leftJoin(userAccount, eq(userAccount.id, studentLeaveRequest.appliedByUserId))
    .leftJoin(enrolment, and(eq(enrolment.studentId, student.id), eq(enrolment.status, 'active')))
    .leftJoin(schoolClass, eq(schoolClass.id, enrolment.classId))
    .leftJoin(section, eq(section.id, enrolment.sectionId))
    .where(where)
    .orderBy(desc(studentLeaveRequest.createdAt))
    .limit(200);
}

export function registerStudentLeave(app: FastifyInstance) {
  app.post('/students/:id/leave', { preHandler: ANYONE }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const input = applyInput.parse(req.body);
    const auth = authOf(req);
    const out = await inSchool(app, req, async (tx) => {
      const [kid] = await tx.select().from(student).where(eq(student.id, id));
      if (!kid) throw notFound('Student');
      const place = await placeOf(tx, id);
      const decider = canDecide(auth, place);
      const parent = !decider && (await isParentOf(tx, auth, id));
      if (!decider && !parent && !auth.roles.includes('admin')) {
        throw new AppError(403, 'forbidden', 'You can apply only for your own child.');
      }
      const toDate = input.toDate ?? input.fromDate;
      const today = todayIst();
      if (input.fromDate < addDays(today, -7)) {
        throw badRequest('Leave can be applied for at most 7 days back.');
      }
      if (toDate > addDays(input.fromDate, 60)) throw badRequest('A leave can be at most 60 days.');
      const [overlap] = await tx
        .select({ id: studentLeaveRequest.id })
        .from(studentLeaveRequest)
        .where(
          and(
            eq(studentLeaveRequest.studentId, id),
            inArray(studentLeaveRequest.status, ['waiting', 'approved']),
            lte(studentLeaveRequest.fromDate, toDate),
            gte(studentLeaveRequest.toDate, input.fromDate),
          ),
        );
      if (overlap) throw badRequest('There is already a leave for some of these days.');
      if (input.attachmentFileId) {
        await ownUpload(tx, auth, input.attachmentFileId, 'leave_document');
      }
      const [row] = await tx
        .insert(studentLeaveRequest)
        .values({
          schoolId: auth.schoolId,
          studentId: id,
          fromDate: input.fromDate,
          toDate,
          dayPart: input.dayPart,
          reason: input.reason,
          attachmentFileId: input.attachmentFileId ?? null,
          appliedByUserId: auth.userId,
          appliedVia: parent ? 'web' : 'office',
          // Staff who can decide record the leave as approved straight away.
          status: decider ? 'approved' : 'waiting',
          decidedBy: decider ? auth.userId : null,
          decidedAt: decider ? new Date() : null,
          ...stamp(req, 'create'),
        })
        .returning();
      if (decider) await applyToMarkedDays(tx, auth, row!);
      await audit(tx, req, 'create', 'student_leave_request', row!.id, {
        fromDate: input.fromDate,
        toDate,
        dayPart: input.dayPart,
        approved: decider,
      });
      return (await requestRows(tx, eq(studentLeaveRequest.id, row!.id)))[0];
    });
    return reply.code(201).send(out);
  });

  /** The note sent with a request: the office, the class teacher and the child's parents. */
  app.get('/leave-requests/:id/attachment', { preHandler: ANYONE }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const [r] = await tx.select().from(studentLeaveRequest).where(eq(studentLeaveRequest.id, id));
      if (!r) throw notFound('Leave request');
      const office = auth.roles.includes('admin') || auth.roles.includes('accountant');
      if (
        !office &&
        !canDecide(auth, await placeOf(tx, r.studentId)) &&
        !(await isParentOf(tx, auth, r.studentId))
      ) {
        throw new AppError(403, 'forbidden', 'You cannot see this leave request.');
      }
      return sendFile(app, tx, reply, r.attachmentFileId);
    });
  });

  /** Requests the caller can see: their children (parent), their sections (teacher), all (office). */
  app.get('/leave-requests', { preHandler: ANYONE }, async (req) => {
    const q = z
      .object({
        status: z.enum(['waiting', 'approved', 'rejected', 'cancelled', 'all']).default('all'),
        studentId: z.uuid().optional(),
      })
      .parse(req.query);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const office = auth.roles.includes('admin') || auth.roles.includes('accountant');
      let scope = undefined as ReturnType<typeof inArray> | undefined;
      if (!office) {
        const ids = new Set<string>();
        if (auth.roles.includes('teacher')) {
          const mine = await tx
            .select({ id: enrolment.studentId })
            .from(enrolment)
            .innerJoin(section, eq(section.id, enrolment.sectionId))
            .where(
              and(
                eq(section.classTeacherMembershipId, auth.membershipId),
                eq(enrolment.status, 'active'),
              ),
            );
          mine.forEach((m) => ids.add(m.id));
        }
        if (auth.roles.includes('parent')) {
          const kids = await tx
            .select({ id: studentGuardian.studentId })
            .from(studentGuardian)
            .innerJoin(guardian, eq(guardian.id, studentGuardian.guardianId))
            .where(eq(guardian.userId, auth.userId));
          kids.forEach((k) => ids.add(k.id));
        }
        if (ids.size === 0) return { requests: [] };
        scope = inArray(studentLeaveRequest.studentId, [...ids]);
      }
      const rows = await requestRows(
        tx,
        and(
          scope,
          q.status === 'all' ? undefined : eq(studentLeaveRequest.status, q.status),
          q.studentId ? eq(studentLeaveRequest.studentId, q.studentId) : undefined,
        ),
      );
      return { requests: rows };
    });
  });

  app.post('/leave-requests/:id/decide', { preHandler: ANYONE }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = z
      .object({ approve: z.boolean(), note: z.string().trim().max(200).optional() })
      .parse(req.body);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const [r] = await tx
        .select()
        .from(studentLeaveRequest)
        .where(eq(studentLeaveRequest.id, id))
        .for('update');
      if (!r) throw notFound('Leave request');
      if (!canDecide(auth, await placeOf(tx, r.studentId))) {
        throw new AppError(403, 'forbidden', 'Only the class teacher or an Admin can decide.');
      }
      if (r.status !== 'waiting') throw badRequest('This request has already been decided.');
      if (!input.approve && !input.note) throw badRequest('Say why the leave is not approved.');
      const [done] = await tx
        .update(studentLeaveRequest)
        .set({
          status: input.approve ? 'approved' : 'rejected',
          decidedBy: auth.userId,
          decidedAt: new Date(),
          decisionNote: input.note ?? null,
          ...stamp(req, 'update'),
        })
        .where(eq(studentLeaveRequest.id, id))
        .returning();
      if (input.approve) await applyToMarkedDays(tx, auth, done!);
      await audit(tx, req, input.approve ? 'approve' : 'reject', 'student_leave_request', id, {
        note: input.note,
      });
      return (await requestRows(tx, eq(studentLeaveRequest.id, id)))[0];
    });
  });

  /** The parent (before the leave starts) or the class teacher or an Admin may cancel. */
  app.post('/leave-requests/:id/cancel', { preHandler: ANYONE }, async (req) => {
    const { id } = idParam.parse(req.params);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const [r] = await tx
        .select()
        .from(studentLeaveRequest)
        .where(eq(studentLeaveRequest.id, id))
        .for('update');
      if (!r) throw notFound('Leave request');
      const decider = canDecide(auth, await placeOf(tx, r.studentId));
      const parent = await isParentOf(tx, auth, r.studentId);
      if (!decider && !parent)
        throw new AppError(403, 'forbidden', 'You cannot cancel this leave.');
      if (r.status !== 'waiting' && r.status !== 'approved') {
        throw badRequest('Only a waiting or approved leave can be cancelled.');
      }
      if (!decider && r.status === 'approved' && r.fromDate <= todayIst()) {
        throw badRequest('This leave has started. Ask the class teacher to change it.');
      }
      await tx
        .update(studentLeaveRequest)
        .set({ status: 'cancelled', ...stamp(req, 'update') })
        .where(eq(studentLeaveRequest.id, id));
      if (r.status === 'approved') await removeFromMarkedDays(tx, auth, id);
      await audit(tx, req, 'cancel', 'student_leave_request', id);
      return (await requestRows(tx, eq(studentLeaveRequest.id, id)))[0];
    });
  });
}

/** Approved leave covering a date, for the students of a section (used when marking). */
export async function approvedLeaveOn(tx: Tx, studentIds: string[], date: string) {
  if (studentIds.length === 0) return [];
  return tx
    .select({
      id: studentLeaveRequest.id,
      studentId: studentLeaveRequest.studentId,
      dayPart: studentLeaveRequest.dayPart,
    })
    .from(studentLeaveRequest)
    .where(
      and(
        inArray(studentLeaveRequest.studentId, studentIds),
        eq(studentLeaveRequest.status, 'approved'),
        lte(studentLeaveRequest.fromDate, date),
        gte(studentLeaveRequest.toDate, date),
      ),
    );
}
