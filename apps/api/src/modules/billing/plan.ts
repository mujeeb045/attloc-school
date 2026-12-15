import {
  and,
  countedStudents,
  currentPlan,
  desc,
  eq,
  gte,
  isNull,
  lte,
  offer,
  or,
  plan,
  planPrice,
  type Tx,
} from '@attloc/db';
import { AppError } from '../../errors.js';
import { todayIst } from '../fees/util.js';

/** Upgrade prompt when a school would go over its plan's student limit (FR-BIL-01). */
export function limitMessage(planName: string, limit: number, counted: number, adding: number) {
  const room = Math.max(0, limit - counted);
  const what = adding === 1 ? 'this student' : `${adding} students`;
  return (
    `The ${planName} plan is for up to ${limit} students and you have ${counted}, ` +
    `so there is room for ${room} more. To add ${what}, upgrade to Pro in Settings > Plan and billing.`
  );
}

/** Refuse a save that would take the school over its student limit. */
export async function assertStudentRoom(tx: Tx, schoolId: string, adding: number) {
  const p = await currentPlan(tx, schoolId, todayIst());
  const counted = await countedStudents(tx, schoolId);
  if (counted + adding > p.studentLimit) {
    throw new AppError(402, 'plan_limit', limitMessage(p.name, p.studentLimit, counted, adding));
  }
}

/** Today's price for each active tier (dated price list, FR-BIL-07). */
export async function priceList(tx: Tx, today = todayIst()) {
  const plans = await tx
    .select()
    .from(plan)
    .where(eq(plan.status, 'active'))
    .orderBy(plan.sortOrder);
  const prices = await tx
    .select()
    .from(planPrice)
    .where(
      and(
        lte(planPrice.validFrom, today),
        or(isNull(planPrice.validTo), gte(planPrice.validTo, today)),
      ),
    )
    .orderBy(desc(planPrice.validFrom));
  return plans.map((p) => {
    const price = prices.find((x) => x.planCode === p.code);
    return {
      code: p.code,
      name: p.name,
      studentLimit: p.studentLimit,
      isPro: p.isPro,
      yearlyPricePaise: price?.yearlyPricePaise ?? 0,
      monthlyCredits: price?.monthlyCredits ?? 0,
    };
  });
}

/** Offers open to everyone today (no coupon needed), biggest first. */
export async function openOffers(tx: Tx, today = todayIst()) {
  const rows = await tx
    .select()
    .from(offer)
    .where(
      and(
        eq(offer.status, 'active'),
        isNull(offer.couponCode),
        lte(offer.validFrom, today),
        or(isNull(offer.validTo), gte(offer.validTo, today)),
      ),
    );
  return rows
    .filter((o) => o.maxUses === null || o.usedCount < o.maxUses)
    .map((o) => ({
      code: o.code,
      name: o.name,
      kind: o.kind,
      value: o.value,
      firstYearOnly: o.firstYearOnly,
      appliesToPlans: o.appliesToPlans,
      validTo: o.validTo,
    }));
}
