import {
  and,
  desc,
  eq,
  gte,
  invoice,
  invoiceCounter,
  isNull,
  lte,
  offer,
  or,
  plan,
  planPrice,
  school,
  schoolSubscription,
  sql,
  type Tx,
} from '@attloc/db';
import { AppError, badRequest } from '../../errors.js';

/* Invoices and plan changes for schools (FR-BIL-03, FR-BIL-07 school details). */

export interface Seller {
  name: string;
  address: string;
  state: string;
  gstin: string | null;
}

export const GST_PERCENT = 18;

const addDays = (d: string, n: number) =>
  new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const addYears = (d: string, n: number) => {
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  return `${y + n}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
};
const showDate = (d: string) => d.split('-').reverse().join('-');
const daysBetween = (a: string, b: string) =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** "2026-27" for any date from April 2026 to March 2027. */
export function financialYear(date: string): string {
  const [y, m] = date.split('-').map(Number) as [number, number];
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/** Attloc charges GST only once it is registered: a GSTIN is set in the server settings. */
export const gstRegistered = (seller: Seller) => !!seller.gstin?.trim();

/**
 * CGST + SGST inside our state, IGST across states; split so the parts add up exactly.
 * Not registered (no GSTIN, under the ₹20 lakh threshold): no GST at all.
 */
export function gstFor(
  taxablePaise: number,
  sellerState: string,
  buyerState: string | null,
  registered = true,
) {
  if (!registered) return { cgst: 0, sgst: 0, igst: 0, total: taxablePaise };
  const tax = Math.round((taxablePaise * GST_PERCENT) / 100);
  const same = !buyerState || buyerState.trim().toLowerCase() === sellerState.trim().toLowerCase();
  if (!same) return { cgst: 0, sgst: 0, igst: tax, total: taxablePaise + tax };
  const cgst = Math.floor(tax / 2);
  return { cgst, sgst: tax - cgst, igst: 0, total: taxablePaise + tax };
}

async function nextInvoiceNo(tx: Tx, issuedOn: string): Promise<string> {
  const fy = financialYear(issuedOn);
  const [row] = await tx
    .insert(invoiceCounter)
    .values({ financialYear: fy, lastNo: 1 })
    .onConflictDoUpdate({
      target: invoiceCounter.financialYear,
      set: { lastNo: sql`${invoiceCounter.lastNo} + 1` },
    })
    .returning();
  return `ATL/${fy}/${String(row!.lastNo).padStart(5, '0')}`;
}

/** The plan price in force on a date. */
async function priceOn(tx: Tx, planCode: string, date: string) {
  const [p] = await tx
    .select()
    .from(planPrice)
    .where(
      and(
        eq(planPrice.planCode, planCode),
        lte(planPrice.validFrom, date),
        or(isNull(planPrice.validTo), gte(planPrice.validTo, date)),
      ),
    )
    .orderBy(desc(planPrice.validFrom))
    .limit(1);
  if (!p) throw badRequest('That plan has no price on that date.');
  return p;
}

/** Biggest offer the school qualifies for; offers never stack (FR-BIL-07). */
async function bestOffer(
  tx: Tx,
  planCode: string,
  date: string,
  listPaise: number,
  firstPaidYear: boolean,
  coupon: string | null,
) {
  const rows = await tx
    .select()
    .from(offer)
    .where(
      and(
        eq(offer.status, 'active'),
        lte(offer.validFrom, date),
        or(isNull(offer.validTo), gte(offer.validTo, date)),
      ),
    );
  if (coupon && !rows.some((o) => o.couponCode === coupon)) {
    throw badRequest('That coupon is not valid on that date.');
  }
  let best: { offer: (typeof rows)[number]; discount: number } | null = null;
  for (const o of rows) {
    if (o.couponCode && o.couponCode !== coupon) continue;
    if (o.appliesToPlans.length > 0 && !o.appliesToPlans.includes(planCode)) continue;
    if ((o.firstYearOnly || o.newSchoolsOnly) && !firstPaidYear) continue;
    if (o.maxUses !== null && o.usedCount >= o.maxUses) continue;
    const discount = Math.min(
      listPaise,
      o.kind === 'percent' ? Math.round((listPaise * o.value) / 100) : o.value,
    );
    if (!best || discount > best.discount) best = { offer: o, discount };
  }
  return best;
}

export interface PlanChange {
  schoolId: string;
  planCode: string;
  startsOn: string;
  /** Invoice date. */
  today: string;
  coupon: string | null;
  userId: string;
  note: string;
}

/**
 * Put a school on a Pro plan for a year from a date and issue the invoice. Moving up from a
 * paid plan credits the unused days of the old one (pro-rata); moving down waits for renewal.
 */
export async function changePlan(tx: Tx, seller: Seller, input: PlanChange) {
  const [target] = await tx.select().from(plan).where(eq(plan.code, input.planCode));
  if (!target || !target.isPro) throw badRequest('Choose a Pro plan.');
  const [buyer] = await tx.select().from(school).where(eq(school.id, input.schoolId));
  if (!buyer) throw new AppError(404, 'not_found', 'School not found.');

  const subs = await tx
    .select({ sub: schoolSubscription, plan })
    .from(schoolSubscription)
    .innerJoin(plan, eq(plan.code, schoolSubscription.planCode))
    .where(eq(schoolSubscription.schoolId, input.schoolId))
    .orderBy(desc(schoolSubscription.endsOn));
  const covering = subs.find(
    (s) =>
      ['trial', 'active'].includes(s.sub.status) &&
      s.sub.startsOn <= input.startsOn &&
      s.sub.endsOn >= input.startsOn,
  );
  const paid = covering?.sub.status === 'active' ? covering : undefined;

  if (paid && paid.plan.code === target.code) {
    throw badRequest(`The school is already on ${target.name} until ${paid.sub.endsOn}.`);
  }
  if (paid && target.studentLimit < paid.plan.studentLimit) {
    await tx
      .update(schoolSubscription)
      .set({ pendingPlanCode: target.code, updatedBy: input.userId, updatedAt: new Date() })
      .where(eq(schoolSubscription.id, paid.sub.id));
    return { kind: 'downgrade_at_renewal' as const, renewsOn: addDays(paid.sub.endsOn, 1) };
  }

  const price = await priceOn(tx, target.code, input.startsOn);
  const firstPaidYear = !subs.some((s) => s.sub.status === 'active' && s.sub.pricePaise > 0);
  const best = await bestOffer(
    tx,
    target.code,
    input.startsOn,
    price.yearlyPricePaise,
    firstPaidYear,
    input.coupon,
  );
  const discount = best?.discount ?? 0;

  // Pro-rata credit for the unused days of a paid plan being replaced.
  let prorata = 0;
  if (paid) {
    const paidFor = paid.sub.pricePaise - paid.sub.discountPaise;
    const term = daysBetween(paid.sub.startsOn, paid.sub.endsOn) + 1;
    const unused = daysBetween(input.startsOn, paid.sub.endsOn) + 1;
    prorata = Math.round((paidFor * unused) / term);
  }
  if (covering) {
    await tx
      .update(schoolSubscription)
      .set({
        endsOn: addDays(input.startsOn, -1),
        status: covering.sub.status === 'trial' ? 'trial' : 'active',
        updatedBy: input.userId,
        updatedAt: new Date(),
      })
      .where(eq(schoolSubscription.id, covering.sub.id));
  }

  const taxable = Math.max(0, price.yearlyPricePaise - discount - prorata);
  // The rule in force on the day the invoice is issued; earlier invoices never change.
  const registered = gstRegistered(seller);
  const gst = gstFor(taxable, seller.state, buyer.state, registered);
  const endsOn = addDays(addYears(input.startsOn, 1), -1);
  const issuedOn = input.today;
  const [inv] = await tx
    .insert(invoice)
    .values({
      schoolId: buyer.id,
      invoiceNo: await nextInvoiceNo(tx, issuedOn),
      kind: 'subscription',
      description: `Attloc ${target.name} plan, ${showDate(input.startsOn)} to ${showDate(endsOn)}`,
      planCode: target.code,
      periodFrom: input.startsOn,
      periodTo: endsOn,
      listPricePaise: price.yearlyPricePaise,
      offerId: best?.offer.id ?? null,
      discountPaise: discount,
      prorataCreditPaise: prorata,
      taxablePaise: taxable,
      cgstPaise: gst.cgst,
      sgstPaise: gst.sgst,
      igstPaise: gst.igst,
      totalPaise: gst.total,
      seller: {
        ...seller,
        gstin: registered ? seller.gstin!.trim() : null,
        gstRegistered: registered,
        sac: '998315',
      },
      buyer: {
        name: buyer.name,
        address: [buyer.address, buyer.city, buyer.state, buyer.pincode].filter(Boolean).join(', '),
        gstin: buyer.gstin,
        state: buyer.state,
      },
      placeOfSupply: buyer.state,
      issuedOn,
      dueOn: addDays(issuedOn, 15),
      createdBy: input.userId,
      updatedBy: input.userId,
    })
    .returning();
  if (best) {
    await tx
      .update(offer)
      .set({ usedCount: sql`${offer.usedCount} + 1` })
      .where(eq(offer.id, best.offer.id));
  }
  const [sub] = await tx
    .insert(schoolSubscription)
    .values({
      schoolId: buyer.id,
      planCode: target.code,
      status: 'active',
      startsOn: input.startsOn,
      endsOn,
      pricePaise: price.yearlyPricePaise,
      offerId: best?.offer.id ?? null,
      discountPaise: discount,
      invoiceId: inv!.id,
      source: paid ? 'upgrade' : 'signup',
      note: input.note,
      createdBy: input.userId,
      updatedBy: input.userId,
    })
    .returning();
  return { kind: 'invoiced' as const, invoice: inv!, subscription: sub! };
}
