import { and, asc, eq, gte, inArray, sql } from 'drizzle-orm';
import type { Db, Tx } from './client.js';
import { currentPlan } from './plans.js';
import { planPrice } from './schema/billing.js';
import { creditEntry } from './schema/credits.js';
import { school } from './schema/platform.js';

/* Message credits (FR-NOT-07, CHG-05). See schema/credits.ts for the ledger idea. */

type Q = Db | Tx;
const LOTS = ['bundle', 'grant', 'topup'] as const;

const monthEnd = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
const addMonths = (d: string, n: number) => {
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1 + n, day));
  return new Date(t.getTime() - 86_400_000).toISOString().slice(0, 10);
};

/** Lots with credits left on a date: the monthly bundle first, then the soonest to expire. */
export async function openLots(q: Q, schoolId: string, today: string) {
  const rows = await q
    .select({
      id: creditEntry.id,
      kind: creditEntry.kind,
      credits: creditEntry.credits,
      expiresOn: creditEntry.expiresOn,
      used: sql<number>`coalesce((select -sum(u.credits) from credit_entry u where u.lot_id = credit_entry.id), 0)::int`,
    })
    .from(creditEntry)
    .where(
      and(
        eq(creditEntry.schoolId, schoolId),
        inArray(creditEntry.kind, [...LOTS]),
        gte(creditEntry.expiresOn, today),
      ),
    )
    .orderBy(asc(creditEntry.expiresOn), asc(creditEntry.at));
  return rows
    .map((r) => ({ ...r, left: r.credits - Number(r.used) }))
    .filter((r) => r.left > 0)
    .sort((a, b) => Number(b.kind === 'bundle') - Number(a.kind === 'bundle'));
}

export async function creditBalance(q: Q, schoolId: string, today: string) {
  const lots = await openLots(q, schoolId, today);
  const bundle = lots.filter((l) => l.kind === 'bundle').reduce((s, l) => s + l.left, 0);
  const other = lots.filter((l) => l.kind !== 'bundle').reduce((s, l) => s + l.left, 0);
  return {
    bundle,
    bundleEndsOn: lots.find((l) => l.kind === 'bundle')?.expiresOn ?? null,
    topup: other,
    total: bundle + other,
  };
}

/**
 * Take credits for one message. Returns false (and takes nothing) if there aren't enough.
 * Callers hold a transaction; the school row is locked so two senders can't overspend.
 */
export async function useCredits(
  tx: Tx,
  schoolId: string,
  credits: number,
  today: string,
  messageId: string,
): Promise<boolean> {
  if (credits <= 0) return true;
  await tx.select({ id: school.id }).from(school).where(eq(school.id, schoolId)).for('update');
  const lots = await openLots(tx, schoolId, today);
  if (lots.reduce((s, l) => s + l.left, 0) < credits) return false;
  let need = credits;
  for (const lot of lots) {
    if (need === 0) break;
    const take = Math.min(need, lot.left);
    await tx.insert(creditEntry).values({
      schoolId,
      kind: 'use',
      credits: -take,
      lotId: lot.id,
      messageId,
    });
    need -= take;
  }
  return true;
}

/** Give a message's credits back (the provider refused it before sending). */
export async function refundCredits(tx: Tx, messageId: string) {
  const uses = await tx
    .select()
    .from(creditEntry)
    .where(and(eq(creditEntry.messageId, messageId), eq(creditEntry.kind, 'use')));
  for (const u of uses) {
    await tx.insert(creditEntry).values({
      schoolId: u.schoolId,
      kind: 'refund',
      credits: -u.credits,
      lotId: u.lotId,
      messageId,
    });
  }
}

/** A top-up pack or Attloc's gift: credits valid for some months from a date. */
export async function addCreditLot(
  q: Q,
  input: {
    schoolId: string;
    kind: 'topup' | 'grant';
    credits: number;
    from: string;
    months: number;
    invoiceId?: string | null;
    note?: string | null;
    userId?: string | null;
  },
) {
  const [lot] = await q
    .insert(creditEntry)
    .values({
      schoolId: input.schoolId,
      kind: input.kind,
      credits: input.credits,
      expiresOn: addMonths(input.from, input.months),
      invoiceId: input.invoiceId ?? null,
      note: input.note ?? null,
      createdBy: input.userId ?? null,
      updatedBy: input.userId ?? null,
    })
    .returning();
  return lot!;
}

/**
 * Nightly (worker): each school on a paid Pro year gets this month's bundle once, the size
 * the price list gives its plan today. Trials get none yet (FR-BIL-04 trial credits).
 */
export async function grantMonthlyBundles(db: Db, today: string): Promise<number> {
  const month = today.slice(0, 7);
  const schools = await db
    .select({ id: school.id })
    .from(school)
    .where(eq(school.status, 'active'));
  let n = 0;
  for (const s of schools) {
    const p = await currentPlan(db, s.id, today);
    if (!p.isPro || p.status !== 'active') continue;
    const [price] = await db
      .select({ credits: planPrice.monthlyCredits })
      .from(planPrice)
      .where(
        and(
          eq(planPrice.planCode, p.code),
          sql`${planPrice.validFrom} <= ${today}::date`,
          sql`(${planPrice.validTo} is null or ${planPrice.validTo} >= ${today}::date)`,
        ),
      )
      .orderBy(sql`${planPrice.validFrom} desc`)
      .limit(1);
    if (!price || price.credits <= 0) continue;
    const added = await db
      .insert(creditEntry)
      .values({
        schoolId: s.id,
        kind: 'bundle',
        credits: price.credits,
        month,
        expiresOn: monthEnd(month),
      })
      .onConflictDoNothing()
      .returning({ id: creditEntry.id });
    n += added.length;
  }
  return n;
}
