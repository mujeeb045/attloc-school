import { and, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm';
import { weeklyOff, type SaturdayRule } from '@attloc/shared';
import type { Db, Tx } from './client.js';
import { outstandingSql } from './fees.js';
import { isPro } from './plans.js';
import { payment, studentDue } from './schema/fees.js';
import { feeReminderRule, message, notificationSetting } from './schema/messaging.js';
import { academicYear, holiday } from './schema/setup.js';
import { guardian, student, studentGuardian } from './schema/students.js';

/*
 * Automatic messages (FR-NOT-03 to 05): absence alerts, fee reminders and payment
 * confirmations, queued as push + inbox messages for each parent number that gets
 * messages. The worker sends them. Absence alerts and fee reminders are Pro features
 * (CHG-03); payment confirmations go on every plan (FR-NOT-05).
 */

type Q = Db | Tx;

const money = (paise: number) =>
  `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const showDate = (d: string) => d.split('-').reverse().join('-');
const addDays = (d: string, n: number) =>
  new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

export async function settingsOf(q: Q, schoolId: string) {
  const [s] = await q
    .select()
    .from(notificationSetting)
    .where(eq(notificationSetting.schoolId, schoolId));
  return {
    absenceAlertOn: s?.absenceAlertOn ?? true,
    feeRemindersOn: s?.feeRemindersOn ?? true,
  };
}

/** Parent numbers that get messages for these students (with a login). */
async function parentsOf(q: Q, studentIds: string[]) {
  if (studentIds.length === 0) return [];
  return q
    .select({
      userId: guardian.userId,
      guardianId: guardian.id,
      studentId: student.id,
      firstName: student.firstName,
      schoolId: student.schoolId,
    })
    .from(studentGuardian)
    .innerJoin(guardian, eq(guardian.id, studentGuardian.guardianId))
    .innerJoin(student, eq(student.id, studentGuardian.studentId))
    .where(
      and(
        inArray(studentGuardian.studentId, studentIds),
        eq(studentGuardian.receivesMessages, true),
        isNotNull(guardian.userId),
      ),
    );
}

/** Tell parents their child was marked absent today; once per child per day. */
export async function queueAbsenceAlerts(
  tx: Tx,
  schoolId: string,
  studentIds: string[],
  date: string,
): Promise<number> {
  if (studentIds.length === 0 || !(await settingsOf(tx, schoolId)).absenceAlertOn) return 0;
  if (!(await isPro(tx, schoolId, date))) return 0;
  const parents = await parentsOf(tx, studentIds);
  let n = 0;
  for (const p of parents) {
    const link = `/children/${p.studentId}/attendance?date=${date}`;
    const [already] = await tx
      .select({ id: message.id })
      .from(message)
      .where(
        and(eq(message.purpose, 'alert'), eq(message.userId, p.userId!), eq(message.link, link)),
      );
    if (already) continue;
    await tx.insert(message).values({
      schoolId,
      userId: p.userId,
      studentId: p.studentId,
      guardianId: p.guardianId,
      purpose: 'alert',
      title: `${p.firstName} is absent today`,
      body: `${p.firstName} was marked absent today, ${showDate(date)}. If this is a mistake, please tell the class teacher.`,
      link,
    });
    n += 1;
  }
  return n;
}

/** Confirm a payment to the student's parents, with the receipt number (FR-NOT-05). */
export async function queuePaymentConfirmation(
  tx: Tx,
  schoolId: string,
  paymentId: string,
  receiptNo: string,
  receiptId: string,
): Promise<void> {
  const [p] = await tx.select().from(payment).where(eq(payment.id, paymentId));
  if (!p) return;
  for (const g of await parentsOf(tx, [p.studentId])) {
    await tx.insert(message).values({
      schoolId,
      userId: g.userId,
      studentId: g.studentId,
      guardianId: g.guardianId,
      purpose: 'receipt',
      title: `Fees received for ${g.firstName}`,
      body: `We received ${money(p.amountPaise)} for ${g.firstName} on ${showDate(p.paidOn)}. Receipt ${receiptNo}. Thank you.`,
      link: `/receipts/${receiptId}`,
    });
  }
}

/** Is a date a reminder day for this rule, given how far it is from the due date? */
export function isReminderDay(
  rule: {
    daysBefore: number;
    onDueDate: boolean;
    firstDaysAfter: number;
    repeatEveryDays: number;
    repeatMax: number;
  },
  dueOn: string,
  today: string,
): boolean {
  const d = daysBetween(dueOn, today); // negative before the due date
  if (rule.daysBefore > 0 && d === -rule.daysBefore) return true;
  if (rule.onDueDate && d === 0) return true;
  if (rule.firstDaysAfter > 0 && d === rule.firstDaysAfter) return true;
  if (rule.firstDaysAfter > 0 && rule.repeatEveryDays > 0 && d > rule.firstDaysAfter) {
    const k = (d - rule.firstDaysAfter) / rule.repeatEveryDays;
    return Number.isInteger(k) && k <= rule.repeatMax;
  }
  return false;
}

/** A school's student holiday or weekly off (no reminders go on those days). */
async function studentDayOff(q: Q, schoolId: string, date: string) {
  const [y] = await q
    .select({ rule: academicYear.saturdayRule })
    .from(academicYear)
    .where(
      and(
        eq(academicYear.schoolId, schoolId),
        sql`${academicYear.startsOn} <= ${date}::date and ${academicYear.endsOn} >= ${date}::date`,
      ),
    );
  if (weeklyOff(date, (y?.rule ?? 'all_working') as SaturdayRule)) return true;
  const [h] = await q
    .select({ id: holiday.id })
    .from(holiday)
    .where(
      and(
        eq(holiday.schoolId, schoolId),
        sql`${holiday.fromDate} <= ${date}::date and ${holiday.toDate} >= ${date}::date`,
        inArray(holiday.audience, ['everyone', 'students']),
        sql`cardinality(${holiday.classIds}) = 0`,
      ),
    );
  return !!h;
}

/**
 * Daily fee reminders across schools (runs as the platform role). At most one reminder a
 * parent a day, listing every child's dues that hit a reminder day. A reminder day that
 * falls on a holiday or weekly off is sent on the next school day instead.
 */
export async function queueFeeReminders(db: Db, today: string): Promise<number> {
  const dues = await db
    .select({
      id: studentDue.id,
      schoolId: studentDue.schoolId,
      studentId: studentDue.studentId,
      label: studentDue.label,
      dueOn: studentDue.dueOn,
      outstanding: outstandingSql,
    })
    .from(studentDue)
    .where(
      and(
        inArray(studentDue.status, ['open', 'part_paid']),
        gte(studentDue.dueOn, addDays(today, -400)),
        sql`${studentDue.dueOn} <= ${addDays(today, 31)}::date`,
      ),
    );
  const bySchool = new Map<string, ((typeof dues)[number] & { outstanding: number })[]>();
  for (const raw of dues) {
    const d = { ...raw, outstanding: Number(raw.outstanding) };
    if (d.outstanding <= 0) continue;
    bySchool.set(d.schoolId, [...(bySchool.get(d.schoolId) ?? []), d]);
  }
  let queued = 0;
  for (const [schoolId, list] of bySchool) {
    if (!(await settingsOf(db, schoolId)).feeRemindersOn) continue;
    if (!(await isPro(db, schoolId, today))) continue;
    if (await studentDayOff(db, schoolId, today)) continue;
    const [r] = await db
      .select()
      .from(feeReminderRule)
      .where(eq(feeReminderRule.schoolId, schoolId));
    const rule = r ?? {
      daysBefore: 3,
      onDueDate: true,
      firstDaysAfter: 7,
      repeatEveryDays: 15,
      repeatMax: 3,
    };
    // Days since the last school day: reminders due on days off are caught up today.
    let from = addDays(today, -1);
    for (let i = 0; i < 10 && (await studentDayOff(db, schoolId, from)); i += 1)
      from = addDays(from, -1);
    const caughtUp = Array.from({ length: daysBetween(from, today) }, (_, i) =>
      addDays(from, i + 1),
    );
    const remind = list.filter((d) => caughtUp.some((day) => isReminderDay(rule, d.dueOn, day)));
    if (remind.length === 0) continue;
    const parents = await parentsOf(db, [...new Set(remind.map((d) => d.studentId))]);
    const byUser = new Map<string, typeof parents>();
    for (const p of parents) byUser.set(p.userId!, [...(byUser.get(p.userId!) ?? []), p]);
    for (const [userId, kids] of byUser) {
      const [already] = await db
        .select({ id: message.id })
        .from(message)
        .where(
          and(
            eq(message.userId, userId),
            eq(message.schoolId, schoolId),
            eq(message.purpose, 'fee_reminder'),
            eq(message.link, `/fees?reminder=${today}`),
          ),
        );
      if (already) continue;
      const lines = kids.flatMap((k) =>
        remind
          .filter((d) => d.studentId === k.studentId)
          .map(
            (d) =>
              `${k.firstName}: ${d.label} ${money(d.outstanding)}, ${d.dueOn < today ? 'was due' : 'due'} ${showDate(d.dueOn)}`,
          ),
      );
      const total = remind
        .filter((d) => kids.some((k) => k.studentId === d.studentId))
        .reduce((t, d) => t + d.outstanding, 0);
      await db.insert(message).values({
        schoolId,
        userId,
        studentId: kids[0]!.studentId,
        guardianId: kids[0]!.guardianId,
        purpose: 'fee_reminder',
        title: `Fee reminder: ${money(total)}`,
        body: `${lines.join('\n')}\nPlease pay at the school office. Ignore this if you have already paid.`,
        link: `/fees?reminder=${today}`,
      });
      queued += 1;
    }
  }
  return queued;
}

export { money as formatRupees };
