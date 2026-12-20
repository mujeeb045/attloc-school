import { and, desc, eq, gte, inArray, lte } from 'drizzle-orm';
import type { Db, Tx } from './client.js';
import { plan, schoolSubscription } from './schema/billing.js';
import { creditEntry } from './schema/credits.js';
import { student } from './schema/students.js';

/*
 * The plan a school is on today (FR-BIL-01, 04, 05). A trial or paid subscription row that
 * covers today wins; with none, the school is on Free. Expiry only ends a row, so nothing
 * is ever deleted when a school drops back to Free.
 */

type Q = Db | Tx;

export const TRIAL_DAYS = 14;
export const TRIAL_PLAN = 'pro_300';
/** Free WhatsApp/SMS credits to try paid messages during the trial (FR-BIL-04; Claude's choice). */
export const TRIAL_CREDITS = 50;

export interface CurrentPlan {
  code: string;
  name: string;
  studentLimit: number;
  isPro: boolean;
  /** 'free' when no subscription covers today. */
  status: 'free' | 'trial' | 'active';
  endsOn: string | null;
  subscriptionId: string | null;
}

const addDays = (d: string, n: number) =>
  new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export async function currentPlan(q: Q, schoolId: string, today: string): Promise<CurrentPlan> {
  const [row] = await q
    .select({ sub: schoolSubscription, plan })
    .from(schoolSubscription)
    .innerJoin(plan, eq(plan.code, schoolSubscription.planCode))
    .where(
      and(
        eq(schoolSubscription.schoolId, schoolId),
        inArray(schoolSubscription.status, ['trial', 'active']),
        lte(schoolSubscription.startsOn, today),
        gte(schoolSubscription.endsOn, today),
      ),
    )
    .orderBy(desc(schoolSubscription.endsOn))
    .limit(1);
  if (row) {
    return {
      code: row.plan.code,
      name: row.plan.name,
      studentLimit: row.plan.studentLimit,
      isPro: row.plan.isPro,
      status: row.sub.status === 'trial' ? 'trial' : 'active',
      endsOn: row.sub.endsOn,
      subscriptionId: row.sub.id,
    };
  }
  const [free] = await q.select().from(plan).where(eq(plan.code, 'free'));
  return {
    code: 'free',
    name: free?.name ?? 'Free',
    studentLimit: free?.studentLimit ?? 100,
    isPro: false,
    status: 'free',
    endsOn: null,
    subscriptionId: null,
  };
}

export async function isPro(q: Q, schoolId: string, today: string): Promise<boolean> {
  return (await currentPlan(q, schoolId, today)).isPro;
}

/** Students who count towards the plan: everyone not transferred or left. */
export async function countedStudents(q: Q, schoolId: string): Promise<number> {
  return q.$count(student, and(eq(student.schoolId, schoolId), eq(student.status, 'active')));
}

/** A new school gets 14 days of Pro to try automatic alerts (FR-BIL-04). */
export async function startTrial(tx: Tx, schoolId: string, today: string, userId: string) {
  await tx.insert(schoolSubscription).values({
    schoolId,
    planCode: TRIAL_PLAN,
    status: 'trial',
    startsOn: today,
    endsOn: addDays(today, TRIAL_DAYS - 1),
    source: 'trial',
    createdBy: userId,
    updatedBy: userId,
  });
  // Trial credits end with the trial.
  await tx.insert(creditEntry).values({
    schoolId,
    kind: 'grant',
    credits: TRIAL_CREDITS,
    expiresOn: addDays(today, TRIAL_DAYS - 1),
    note: 'Trial credits',
    createdBy: userId,
    updatedBy: userId,
  });
}
