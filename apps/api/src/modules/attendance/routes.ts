import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  academicYear,
  and,
  asc,
  attendanceChange,
  attendanceDay,
  attendanceMark,
  enrolment,
  eq,
  gte,
  holiday,
  inArray,
  lte,
  or,
  schoolClass,
  section,
  sql,
  student,
  userAccount,
  type Tx,
  queueAbsenceAlerts,
} from '@attloc/db';
import { datesOfMonth, weeklyOff, type SaturdayRule } from '@attloc/shared';
import { authOf, requireRole, STAFF, type Auth } from '../../auth.js';
import { audit, inSchool, stamp } from '../../context.js';
import { AppError, badRequest, notFound } from '../../errors.js';
import { idParam, isoDate } from '../setup/common.js';
import { todayIst } from '../fees/util.js';
import { approvedLeaveOn, registerStudentLeave } from './leave.js';
import { coveredSectionIds, registerStaffLeave } from './staff-leave.js';
import { registerCheckin } from './checkin.js';

/*
 * Student attendance (WBS 1.4.5, FR-ATT-01 to 03). The class teacher marks their section
 * once a day, on the day; everyone is present unless marked absent, late or on leave. An
 * Admin can mark or correct any section on any past school day; a change to a submitted day
 * needs a reason and is kept in attendance_change. Holidays, Sundays and the school's
 * Saturday rule are not school days.
 */

type Status = 'present' | 'absent' | 'late' | 'leave' | 'half_day_leave';

const markInput = z.object({
  date: isoDate,
  marks: z
    .array(
      z.object({
        studentId: z.uuid(),
        status: z.enum(['present', 'absent', 'late', 'leave', 'half_day_leave']),
        dayPart: z.enum(['full', 'first_half', 'second_half']).optional(),
        note: z.string().trim().max(200).optional(),
      }),
    )
    .max(200),
  reason: z.string().trim().min(3).max(200).optional(),
});

const isAdmin = (a: Auth) => a.roles.includes('admin');

/** Is this a school day for the section's class? Returns why not, or null. */
export async function notSchoolDay(tx: Tx, classId: string, date: string): Promise<string | null> {
  const [year] = await tx
    .select()
    .from(academicYear)
    .where(and(lte(academicYear.startsOn, date), gte(academicYear.endsOn, date)));
  if (!year) return 'This date is outside the academic year.';
  const off = weeklyOff(date, year.saturdayRule as SaturdayRule);
  if (off === 'sunday') return 'Sunday';
  if (off === 'saturday') return 'Saturday holiday';
  const [h] = await tx
    .select({ name: holiday.name })
    .from(holiday)
    .where(
      and(
        lte(holiday.fromDate, date),
        gte(holiday.toDate, date),
        inArray(holiday.audience, ['everyone', 'students']),
        sql`(cardinality(${holiday.classIds}) = 0 or ${classId}::uuid = any(${holiday.classIds}))`,
      ),
    )
    .limit(1);
  return h ? `Holiday: ${h.name}` : null;
}

/** Students in a section on a date (their place there covers the date). */
async function studentsOn(tx: Tx, sectionId: string, date: string) {
  return tx
    .select({
      id: student.id,
      firstName: student.firstName,
      lastName: student.lastName,
      admissionNo: student.admissionNo,
      rollNo: enrolment.rollNo,
    })
    .from(enrolment)
    .innerJoin(student, eq(student.id, enrolment.studentId))
    .where(
      and(
        eq(enrolment.sectionId, sectionId),
        lte(enrolment.fromDate, date),
        or(
          eq(enrolment.status, 'active'),
          and(
            inArray(enrolment.status, ['promoted', 'left', 'moved']),
            sql`${enrolment.toDate} >= ${date}::date`,
          ),
        ),
      ),
    )
    .orderBy(sql`${enrolment.rollNo} nulls last`, asc(student.firstName));
}

async function sectionOf(tx: Tx, id: string) {
  const [s] = await tx
    .select({
      id: section.id,
      name: section.name,
      classId: section.classId,
      className: schoolClass.name,
      classTeacherMembershipId: section.classTeacherMembershipId,
      academicYearId: section.academicYearId,
    })
    .from(section)
    .innerJoin(schoolClass, eq(schoolClass.id, section.classId))
    .where(eq(section.id, id));
  if (!s) throw notFound('Section');
  return s;
}

/** What this caller may do with a section on a date. */
async function permission(
  tx: Tx,
  auth: Auth,
  s: { id: string; classTeacherMembershipId: string | null },
  date: string,
) {
  if (isAdmin(auth)) return { canMark: true, markedAs: 'office' as const };
  if (auth.roles.includes('teacher') && s.classTeacherMembershipId === auth.membershipId) {
    // Class teachers mark (and fix) their own section on the day itself.
    return { canMark: date === todayIst(), markedAs: 'class_teacher' as const };
  }
  if (auth.roles.includes('teacher')) {
    // A cover teacher marks while the class teacher is away (FR-ATT-08), on the day itself.
    const covered = await coveredSectionIds(tx, auth.membershipId, date);
    if (covered.includes(s.id)) return { canMark: date === todayIst(), markedAs: 'cover' as const };
  }
  return { canMark: false, markedAs: null };
}

async function sectionDay(tx: Tx, auth: Auth, sectionId: string, date: string) {
  const s = await sectionOf(tx, sectionId);
  const isTeacherHere =
    s.classTeacherMembershipId === auth.membershipId ||
    (await coveredSectionIds(tx, auth.membershipId, date)).includes(s.id);
  if (!isAdmin(auth) && !auth.roles.includes('accountant') && !isTeacherHere) {
    throw new AppError(403, 'forbidden', 'You can only see the sections you are class teacher of.');
  }
  const [day] = await tx
    .select({
      id: attendanceDay.id,
      status: attendanceDay.status,
      markedAs: attendanceDay.markedAs,
      submittedAt: attendanceDay.submittedAt,
      markedByName: userAccount.displayName,
    })
    .from(attendanceDay)
    .leftJoin(userAccount, eq(userAccount.id, attendanceDay.markedBy))
    .where(and(eq(attendanceDay.sectionId, sectionId), eq(attendanceDay.onDate, date)));
  const marks = day
    ? await tx.select().from(attendanceMark).where(eq(attendanceMark.attendanceDayId, day.id))
    : [];
  const kids = await studentsOn(tx, sectionId, date);
  // Before the day is submitted, approved leave shows as Leave already.
  const leaves =
    day?.status === 'submitted'
      ? []
      : await approvedLeaveOn(
          tx,
          kids.map((k) => k.id),
          date,
        );
  const offReason = await notSchoolDay(tx, s.classId, date);
  const perm = await permission(tx, auth, s, date);
  return {
    section: { id: s.id, name: s.name, className: s.className, classId: s.classId },
    date,
    schoolDay: !offReason,
    offReason,
    day: day ?? null,
    canMark: perm.canMark && !offReason && date <= todayIst(),
    needsReason: !!day && day.status === 'submitted' && perm.markedAs === 'office',
    students: kids.map((k) => {
      const m = marks.find((x) => x.studentId === k.id);
      const l = m ? undefined : leaves.find((x) => x.studentId === k.id);
      const fromLeave: Status | null = l
        ? l.dayPart === 'full'
          ? 'leave'
          : 'half_day_leave'
        : null;
      return {
        ...k,
        status: (m?.status ?? fromLeave ?? 'present') as Status,
        dayPart: m?.dayPart ?? l?.dayPart ?? 'full',
        note: m?.note ?? null,
        fromLeaveRequest: !!m?.leaveRequestId || !!l,
      };
    }),
  };
}

export async function attendanceRoutes(app: FastifyInstance): Promise<void> {
  registerStudentLeave(app);
  registerStaffLeave(app);
  registerCheckin(app);
  const staff = { preHandler: requireRole(STAFF) };
  const office = { preHandler: requireRole(['admin', 'accountant']) };

  /** Sections the caller marks (class teacher) or every section (office), with today's state. */
  app.get('/attendance/sections', staff, async (req) => {
    const { date = todayIst() } = z.object({ date: isoDate.optional() }).parse(req.query);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const [year] = await tx
        .select()
        .from(academicYear)
        .where(and(lte(academicYear.startsOn, date), gte(academicYear.endsOn, date)));
      if (!year) return { date, sections: [] };
      const office = isAdmin(auth) || auth.roles.includes('accountant');
      const covered = office ? [] : await coveredSectionIds(tx, auth.membershipId, date);
      const rows = await tx
        .select({
          id: section.id,
          name: section.name,
          classId: section.classId,
          className: schoolClass.name,
          classOrder: schoolClass.sortOrder,
          classTeacherMembershipId: section.classTeacherMembershipId,
          dayStatus: attendanceDay.status,
          absent: attendanceDay.absentCount,
          late: attendanceDay.lateCount,
          leave: attendanceDay.leaveCount,
          present: attendanceDay.presentCount,
          students: sql<number>`(select count(*)::int from enrolment e where e.section_id = ${section.id} and e.status = 'active')`,
        })
        .from(section)
        .innerJoin(schoolClass, eq(schoolClass.id, section.classId))
        .leftJoin(
          attendanceDay,
          and(eq(attendanceDay.sectionId, section.id), eq(attendanceDay.onDate, date)),
        )
        .where(
          and(
            eq(section.academicYearId, year.id),
            office
              ? undefined
              : or(
                  eq(section.classTeacherMembershipId, auth.membershipId),
                  covered.length ? inArray(section.id, covered) : undefined,
                ),
          ),
        )
        .orderBy(asc(schoolClass.sortOrder), asc(section.name));
      const result = [];
      for (const r of rows) {
        const off = await notSchoolDay(tx, r.classId, date);
        const { classOrder: _o, classTeacherMembershipId: _t, ...rest } = r;
        result.push({ ...rest, offReason: off });
      }
      return { date, sections: result };
    });
  });

  app.get('/attendance/sections/:id', staff, async (req) => {
    const { id } = idParam.parse(req.params);
    const { date = todayIst() } = z.object({ date: isoDate.optional() }).parse(req.query);
    return inSchool(app, req, (tx) => sectionDay(tx, authOf(req), id, date));
  });

  /** Submit a section's attendance for a day: send only who is not present (or everyone). */
  app.put('/attendance/sections/:id', staff, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = markInput.parse(req.body);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const s = await sectionOf(tx, id);
      const perm = await permission(tx, auth, s, input.date);
      if (!perm.canMark) {
        throw new AppError(
          403,
          'forbidden',
          perm.markedAs === 'class_teacher' || perm.markedAs === 'cover'
            ? 'Attendance can only be marked on the day. Ask an Admin to correct an earlier day.'
            : 'Only the class teacher or an Admin can mark this section.',
        );
      }
      if (input.date > todayIst()) throw badRequest('Attendance cannot be marked ahead.');
      const off = await notSchoolDay(tx, s.classId, input.date);
      if (off) throw badRequest(`Not a school day (${off}).`);

      const kids = await studentsOn(tx, id, input.date);
      const inSection = new Set(kids.map((k) => k.id));
      for (const m of input.marks) {
        if (!inSection.has(m.studentId)) throw badRequest('A student is not in this section.');
        if (m.status === 'half_day_leave' && (!m.dayPart || m.dayPart === 'full')) {
          throw badRequest('Say which half of the day the half-day leave is for.');
        }
      }
      const wanted = new Map(
        input.marks.filter((m) => m.status !== 'present').map((m) => [m.studentId, m]),
      );

      let [day] = await tx
        .select()
        .from(attendanceDay)
        .where(and(eq(attendanceDay.sectionId, id), eq(attendanceDay.onDate, input.date)))
        .for('update');
      const wasSubmitted = day?.status === 'submitted';
      if (wasSubmitted && perm.markedAs === 'office' && !input.reason) {
        throw badRequest('This day was already submitted. Give a reason for the correction.');
      }
      const old = day
        ? await tx.select().from(attendanceMark).where(eq(attendanceMark.attendanceDayId, day.id))
        : [];
      const counts = { absent: 0, late: 0, leave: 0 };
      for (const m of wanted.values()) {
        if (m.status === 'absent') counts.absent += 1;
        else if (m.status === 'late') counts.late += 1;
        else counts.leave += 1;
      }
      const dayValues = {
        status: 'submitted' as const,
        markedBy: auth.userId,
        markedAs: perm.markedAs,
        submittedAt: new Date(),
        presentCount: kids.length - counts.absent - counts.leave,
        absentCount: counts.absent,
        lateCount: counts.late,
        leaveCount: counts.leave,
      };
      if (day) {
        await tx
          .update(attendanceDay)
          .set({ ...dayValues, ...stamp(req, 'update') })
          .where(eq(attendanceDay.id, day.id));
      } else {
        [day] = await tx
          .insert(attendanceDay)
          .values({
            schoolId: auth.schoolId,
            sectionId: id,
            onDate: input.date,
            ...dayValues,
            ...stamp(req, 'create'),
          })
          .returning();
      }
      const dayId = day!.id;

      // Write the difference: remove marks now present, change or add the rest.
      const changes: { personId: string; oldStatus: string; newStatus: string }[] = [];
      for (const o of old) {
        const w = wanted.get(o.studentId);
        if (!w) {
          await tx.delete(attendanceMark).where(eq(attendanceMark.id, o.id));
          changes.push({ personId: o.studentId, oldStatus: o.status, newStatus: 'present' });
        } else if (
          w.status !== o.status ||
          (w.dayPart ?? 'full') !== o.dayPart ||
          (w.note ?? null) !== o.note
        ) {
          await tx
            .update(attendanceMark)
            .set({
              status: w.status as Exclude<Status, 'present'>,
              dayPart: w.dayPart ?? 'full',
              note: w.note ?? null,
              ...stamp(req, 'update'),
            })
            .where(eq(attendanceMark.id, o.id));
          if (w.status !== o.status) {
            changes.push({ personId: o.studentId, oldStatus: o.status, newStatus: w.status });
          }
        }
      }
      const leaves = await approvedLeaveOn(tx, [...wanted.keys()], input.date);
      for (const w of wanted.values()) {
        if (old.some((o) => o.studentId === w.studentId)) continue;
        const leave =
          w.status === 'leave' || w.status === 'half_day_leave'
            ? leaves.find((l) => l.studentId === w.studentId)
            : undefined;
        await tx.insert(attendanceMark).values({
          leaveRequestId: leave?.id ?? null,
          schoolId: auth.schoolId,
          attendanceDayId: dayId,
          studentId: w.studentId,
          status: w.status as Exclude<Status, 'present'>,
          dayPart: w.dayPart ?? 'full',
          note: w.note ?? null,
          ...stamp(req, 'create'),
        });
        if (wasSubmitted) {
          changes.push({ personId: w.studentId, oldStatus: 'present', newStatus: w.status });
        }
      }
      if (wasSubmitted && changes.length) {
        await tx.insert(attendanceChange).values(
          changes.map((c) => ({
            schoolId: auth.schoolId,
            kind: 'student',
            attendanceDayId: dayId,
            ...c,
            reason: input.reason ?? 'Corrected on the day by the class teacher',
            changedBy: auth.userId,
          })),
        );
      }
      // Absence alerts go only for today's attendance (FR-NOT-03).
      if (input.date === todayIst()) {
        const absent = [...wanted.values()]
          .filter((w) => w.status === 'absent')
          .map((w) => w.studentId);
        await queueAbsenceAlerts(tx, auth.schoolId, absent, input.date);
      }
      await audit(tx, req, wasSubmitted ? 'correct' : 'create', 'attendance_day', dayId, {
        date: input.date,
        ...counts,
        changes: wasSubmitted ? changes.length : undefined,
        reason: input.reason,
      });
      return sectionDay(tx, auth, id, input.date);
    });
  });

  /** Monthly register for a section (FR-ATT-03): a code per student per day and the %. */
  app.get('/attendance/register', staff, async (req) => {
    const q = z
      .object({ sectionId: z.uuid(), month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) })
      .parse(req.query);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const s = await sectionOf(tx, q.sectionId);
      if (
        !isAdmin(auth) &&
        !auth.roles.includes('accountant') &&
        s.classTeacherMembershipId !== auth.membershipId
      ) {
        throw new AppError(403, 'forbidden', 'You can only see your own section.');
      }
      const today = todayIst();
      const dates = datesOfMonth(q.month);
      const days = [];
      for (const d of dates) {
        days.push({
          date: d,
          offReason: d > today ? 'future' : await notSchoolDay(tx, s.classId, d),
        });
      }
      const recorded = await tx
        .select()
        .from(attendanceDay)
        .where(
          and(
            eq(attendanceDay.sectionId, q.sectionId),
            gte(attendanceDay.onDate, dates[0]!),
            lte(attendanceDay.onDate, dates.at(-1)!),
          ),
        );
      const submitted = new Map(
        recorded.filter((r) => r.status === 'submitted').map((r) => [r.onDate, r.id]),
      );
      const marks = submitted.size
        ? await tx
            .select()
            .from(attendanceMark)
            .where(inArray(attendanceMark.attendanceDayId, [...submitted.values()]))
        : [];
      const dateOfDay = new Map([...submitted.entries()].map(([d, id]) => [id, d]));
      const kids = await studentsOn(tx, q.sectionId, dates.at(-1)! < today ? dates.at(-1)! : today);
      const CODE = { absent: 'A', late: 'L', leave: 'Lv', half_day_leave: 'H' } as const;
      const workingMarked = days
        .filter((d) => !d.offReason && submitted.has(d.date))
        .map((d) => d.date);
      return {
        section: { id: s.id, name: s.name, className: s.className },
        month: q.month,
        days: days.map((d) => ({ ...d, marked: submitted.has(d.date) })),
        students: kids.map((k) => {
          const mine = marks.filter((m) => m.studentId === k.id);
          const codes: Record<string, string> = {};
          for (const d of workingMarked) codes[d] = 'P';
          let notPresent = 0;
          for (const m of mine) {
            const d = dateOfDay.get(m.attendanceDayId)!;
            codes[d] = CODE[m.status];
            // Late counts as present; leave (and absence) does not (decided 7 Dec 2026).
            if (m.status === 'absent' || m.status === 'leave') notPresent += 1;
            if (m.status === 'half_day_leave') notPresent += 0.5;
          }
          const worked = workingMarked.length;
          return {
            ...k,
            codes,
            present: worked - notPresent,
            workingDays: worked,
            percent: worked ? Math.round(((worked - notPresent) / worked) * 1000) / 10 : null,
          };
        }),
      };
    });
  });

  /** Today across the school (FR-DSH): which sections are marked, and the totals. */
  app.get('/attendance/daily', office, async (req) => {
    const { date = todayIst() } = z.object({ date: isoDate.optional() }).parse(req.query);
    return inSchool(app, req, async (tx) => {
      const days = await tx
        .select({
          sectionId: attendanceDay.sectionId,
          present: attendanceDay.presentCount,
          absent: attendanceDay.absentCount,
          late: attendanceDay.lateCount,
          leave: attendanceDay.leaveCount,
        })
        .from(attendanceDay)
        .where(and(eq(attendanceDay.onDate, date), eq(attendanceDay.status, 'submitted')));
      const sum = (k: 'present' | 'absent' | 'late' | 'leave') =>
        days.reduce((t, d) => t + d[k], 0);
      return {
        date,
        sectionsMarked: days.length,
        present: sum('present'),
        absent: sum('absent'),
        late: sum('late'),
        leave: sum('leave'),
      };
    });
  });
}
