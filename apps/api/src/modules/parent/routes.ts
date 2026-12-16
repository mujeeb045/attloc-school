import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  and,
  asc,
  attendanceDay,
  attendanceMark,
  enrolment,
  eq,
  gte,
  guardian,
  inArray,
  lte,
  payment,
  receipt,
  schoolClass,
  section,
  student,
  studentGuardian,
  type Tx,
} from '@attloc/db';
import { datesOfMonth } from '@attloc/shared';
import { authOf, requireRole, type Auth } from '../../auth.js';
import { inSchool } from '../../context.js';
import { AppError } from '../../errors.js';
import { notSchoolDay } from '../attendance/routes.js';
import { receiptView, studentFees } from '../fees/payments.js';
import { todayIst } from '../fees/util.js';
import { idParam } from '../setup/common.js';
import { assertConsent, registerConsent } from './consent.js';

/*
 * Parent screens (FR-DSH-02, FR-ATT-04, FR-ACC-03 parent web, FR-ACC-06): a parent sees only
 * the children whose guardian record carries their login. One login sees every child, also
 * siblings, in this school; the school switcher covers children in other schools.
 */

const PARENT = { preHandler: requireRole(['parent']) };
const monthQuery = z.object({
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional(),
});

async function myChildIds(tx: Tx, auth: Auth): Promise<string[]> {
  const rows = await tx
    .selectDistinct({ id: studentGuardian.studentId })
    .from(studentGuardian)
    .innerJoin(guardian, eq(guardian.id, studentGuardian.guardianId))
    .innerJoin(student, eq(student.id, studentGuardian.studentId))
    .where(and(eq(guardian.userId, auth.userId), eq(student.status, 'active')));
  return rows.map((r) => r.id);
}

export async function assertMine(tx: Tx, auth: Auth, studentId: string) {
  await assertConsent(tx, auth);
  if (!(await myChildIds(tx, auth)).includes(studentId)) {
    throw new AppError(404, 'not_found', 'Child not found.');
  }
}

const CODE = {
  absent: 'absent',
  late: 'late',
  leave: 'leave',
  half_day_leave: 'half_day',
} as const;
type DayStatus = 'present' | 'absent' | 'late' | 'leave' | 'half_day' | 'not_marked' | 'off';

/** One child's month: each day's status, and the attendance % the school's register shows. */
async function attendanceMonth(tx: Tx, studentId: string, month: string) {
  const today = todayIst();
  const dates = datesOfMonth(month).filter((d) => d <= today);
  const places = await tx
    .select({
      sectionId: enrolment.sectionId,
      classId: enrolment.classId,
      fromDate: enrolment.fromDate,
      toDate: enrolment.toDate,
    })
    .from(enrolment)
    .where(eq(enrolment.studentId, studentId));
  const placeOn = (d: string) =>
    places.find((p) => p.sectionId && p.fromDate <= d && (!p.toDate || p.toDate >= d));
  const sectionIds = [...new Set(places.map((p) => p.sectionId).filter(Boolean))] as string[];
  const recorded =
    sectionIds.length && dates.length
      ? await tx
          .select()
          .from(attendanceDay)
          .where(
            and(
              inArray(attendanceDay.sectionId, sectionIds),
              eq(attendanceDay.status, 'submitted'),
              gte(attendanceDay.onDate, dates[0]!),
              lte(attendanceDay.onDate, dates.at(-1)!),
            ),
          )
      : [];
  const marks = recorded.length
    ? await tx
        .select()
        .from(attendanceMark)
        .where(
          and(
            eq(attendanceMark.studentId, studentId),
            inArray(
              attendanceMark.attendanceDayId,
              recorded.map((r) => r.id),
            ),
          ),
        )
    : [];
  const days: { date: string; status: DayStatus; note: string | null }[] = [];
  let worked = 0;
  let notPresent = 0;
  for (const d of dates) {
    const place = placeOn(d);
    if (!place) continue;
    const off = await notSchoolDay(tx, place.classId, d);
    if (off) {
      days.push({ date: d, status: 'off', note: off });
      continue;
    }
    const day = recorded.find((r) => r.onDate === d && r.sectionId === place.sectionId);
    if (!day) {
      days.push({ date: d, status: 'not_marked', note: null });
      continue;
    }
    worked += 1;
    const m = marks.find((x) => x.attendanceDayId === day.id);
    const status: DayStatus = m ? CODE[m.status] : 'present';
    if (status === 'absent' || status === 'leave') notPresent += 1;
    if (status === 'half_day') notPresent += 0.5;
    days.push({ date: d, status, note: m?.note ?? null });
  }
  return {
    month,
    days,
    workingDays: worked,
    present: worked - notPresent,
    percent: worked ? Math.round(((worked - notPresent) / worked) * 1000) / 10 : null,
  };
}

export async function parentRoutes(app: FastifyInstance) {
  registerConsent(app);

  /** Parent home: each child with this month's attendance and the next amount due. */
  app.get('/parent/children', PARENT, async (req) => {
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      await assertConsent(tx, auth);
      const ids = await myChildIds(tx, auth);
      if (ids.length === 0) return [];
      const kids = await tx
        .select({
          id: student.id,
          firstName: student.firstName,
          lastName: student.lastName,
          admissionNo: student.admissionNo,
          className: schoolClass.name,
          sectionName: section.name,
        })
        .from(student)
        .leftJoin(
          enrolment,
          and(eq(enrolment.studentId, student.id), eq(enrolment.status, 'active')),
        )
        .leftJoin(schoolClass, eq(schoolClass.id, enrolment.classId))
        .leftJoin(section, eq(section.id, enrolment.sectionId))
        .where(inArray(student.id, ids))
        .orderBy(asc(student.firstName));
      const month = todayIst().slice(0, 7);
      return Promise.all(
        kids.map(async (k) => {
          const att = await attendanceMonth(tx, k.id, month);
          const fees = await studentFees(tx, k.id);
          const open = fees.dues.filter(
            (d) => (d.status === 'open' || d.status === 'part_paid') && d.outstandingPaise > 0,
          );
          const next = open[0] ?? null;
          return {
            ...k,
            attendance: {
              month,
              percent: att.percent,
              present: att.present,
              workingDays: att.workingDays,
              absentToday:
                att.days.find((d) => d.date === todayIst())?.status === 'absent' || false,
            },
            outstandingPaise: open.reduce((s, d) => s + d.outstandingPaise, 0),
            overduePaise: fees.overduePaise,
            nextDue: next
              ? { label: next.label, dueOn: next.dueOn, outstandingPaise: next.outstandingPaise }
              : null,
          };
        }),
      );
    });
  });

  app.get('/parent/children/:id/attendance', PARENT, async (req) => {
    const { id } = idParam.parse(req.params);
    const { month } = monthQuery.parse(req.query);
    return inSchool(app, req, async (tx) => {
      await assertMine(tx, authOf(req), id);
      return attendanceMonth(tx, id, month ?? todayIst().slice(0, 7));
    });
  });

  /** Dues, payments and the ledger, as the office sees them, without office-only notes. */
  app.get('/parent/children/:id/fees', PARENT, async (req) => {
    const { id } = idParam.parse(req.params);
    return inSchool(app, req, async (tx) => {
      await assertMine(tx, authOf(req), id);
      const f = await studentFees(tx, id);
      return {
        balancePaise: f.balancePaise,
        overduePaise: f.overduePaise,
        dues: f.dues,
        ledger: f.ledger,
        payments: f.payments.map(({ cancelReason: _c, ...p }) => p),
      };
    });
  });

  app.get('/parent/receipts/:id', PARENT, async (req) => {
    const { id } = idParam.parse(req.params);
    return inSchool(app, req, async (tx) => {
      const [r] = await tx
        .select({ studentId: payment.studentId })
        .from(receipt)
        .innerJoin(payment, eq(payment.id, receipt.paymentId))
        .where(eq(receipt.id, id));
      if (!r) throw new AppError(404, 'not_found', 'Receipt not found.');
      await assertMine(tx, authOf(req), r.studentId);
      return receiptView(tx, id);
    });
  });
}
