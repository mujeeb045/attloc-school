import { and, desc, eq, gte, isNull, lte, or, sql } from 'drizzle-orm';
import type { Db, Tx } from './client.js';
import { addCreditLot } from './credits.js';
import {
  creditPack,
  invoice,
  invoiceCounter,
  offer,
  plan,
  planPrice,
  schoolSubscription,
} from './schema/billing.js';
import { school } from './schema/platform.js';

/** A refusal the API shows to the person (status code + message), e.g. an invalid coupon. */
export class BillingError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
const badRequest = (message: string) => new BillingError(400, 'invalid', message);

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
/**
 * GST on an amount. Attloc's prices INCLUDE GST (CHG-20): the school pays the price shown,
 * and once Attloc is GST-registered the 18% is worked back out of it (taxable value =
 * amount / 1.18), as CGST + SGST in our own state or IGST elsewhere. Not registered: the
 * whole amount is the value and there is no GST.
 */
export function gstFor(
  amountPaise: number,
  sellerState: string,
  buyerState: string | null,
  registered = true,
) {
  if (!registered) return { taxable: amountPaise, cgst: 0, sgst: 0, igst: 0, total: amountPaise };
  const taxable = Math.round((amountPaise * 100) / (100 + GST_PERCENT));
  const tax = amountPaise - taxable;
  const same = !buyerState || buyerState.trim().toLowerCase() === sellerState.trim().toLowerCase();
  if (!same) return { taxable, cgst: 0, sgst: 0, igst: tax, total: amountPaise };
  const cgst = Math.floor(tax / 2);
  return { taxable, cgst, sgst: tax - cgst, igst: 0, total: amountPaise };
}

async function nextInvoiceNo(tx: Tx, issuedOn: string, prefix = 'ATL'): Promise<string> {
  const fy = financialYear(issuedOn);
  // Credit notes have their own series (ATL/CN/2026-27/00001); the counter key says which.
  const key = prefix === 'ATL' ? fy : `${prefix}:${fy}`;
  const [row] = await tx
    .insert(invoiceCounter)
    .values({ financialYear: key, lastNo: 1 })
    .onConflictDoUpdate({
      target: invoiceCounter.financialYear,
      set: { lastNo: sql`${invoiceCounter.lastNo} + 1` },
    })
    .returning();
  return `${prefix === 'ATL' ? 'ATL' : `ATL/${prefix}`}/${fy}/${String(row!.lastNo).padStart(5, '0')}`;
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
  /** Null when the nightly renewal job issues it. */
  userId: string | null;
  note: string;
  /** Default 'signup' or 'upgrade'; the renewal job passes 'renewal'. */
  source?: 'renewal';
  /** Default 15 days after the invoice date; a renewal is due on its start date. */
  dueOn?: string;
}

/**
 * Put a school on a Pro plan for a year from a date and issue the invoice. Moving up from a
 * paid plan credits the unused days of the old one (pro-rata); moving down waits for renewal.
 */
export async function changePlan(tx: Tx, seller: Seller, input: PlanChange) {
  const [target] = await tx.select().from(plan).where(eq(plan.code, input.planCode));
  if (!target || !target.isPro) throw badRequest('Choose a Pro plan.');
  const [buyer] = await tx.select().from(school).where(eq(school.id, input.schoolId));
  if (!buyer) throw new BillingError(404, 'not_found', 'School not found.');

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
  // Pilot schools pay normal prices after their free year: no first-year offers for them.
  const firstPaidYear = !subs.some(
    (s) => s.sub.source === 'pilot' || (s.sub.status === 'active' && s.sub.pricePaise > 0),
  );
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

  const payable = Math.max(0, price.yearlyPricePaise - discount - prorata);
  // The rule in force on the day the invoice is issued; earlier invoices never change.
  const registered = gstRegistered(seller);
  const gst = gstFor(payable, seller.state, buyer.state, registered);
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
      taxablePaise: gst.taxable,
      cgstPaise: gst.cgst,
      sgstPaise: gst.sgst,
      igstPaise: gst.igst,
      totalPaise: gst.total,
      seller: {
        ...seller,
        gstin: registered ? seller.gstin!.trim() : null,
        gstRegistered: registered,
        gstIncluded: true,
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
      dueOn: input.dueOn ?? addDays(issuedOn, 15),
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
      source: input.source ?? (paid ? 'upgrade' : 'signup'),
      note: input.note,
      createdBy: input.userId,
      updatedBy: input.userId,
    })
    .returning();
  return { kind: 'invoiced' as const, invoice: inv!, subscription: sub! };
}

/** Days before a paid year ends that the renewal invoice is issued. */
export const RENEWAL_NOTICE_DAYS = 15;
/** Days after an invoice's due date that an unpaid school moves to Free (rule of 27 Nov 2026). */
export const UNPAID_GRACE_DAYS = 15;

/**
 * Nightly (worker): issue next year's invoice for each Pro year ending within
 * RENEWAL_NOTICE_DAYS, on the plan the school chose to move down to if any. Trials just end
 * (the school is Free unless it pays). One renewal per school: skipped if a later year exists.
 */
export async function renewPlans(db: Db, seller: Seller, today: string): Promise<number> {
  const ending = await db
    .select()
    .from(schoolSubscription)
    .where(
      and(
        eq(schoolSubscription.status, 'active'),
        gte(schoolSubscription.endsOn, today),
        lte(schoolSubscription.endsOn, addDays(today, RENEWAL_NOTICE_DAYS)),
      ),
    );
  let issued = 0;
  for (const s of ending) {
    const startsOn = addDays(s.endsOn, 1);
    const done = await db.transaction(async (tx) => {
      const later = await tx
        .select({ id: schoolSubscription.id })
        .from(schoolSubscription)
        .where(
          and(
            eq(schoolSubscription.schoolId, s.schoolId),
            gte(schoolSubscription.startsOn, startsOn),
            or(eq(schoolSubscription.status, 'active'), eq(schoolSubscription.status, 'suspended')),
          ),
        );
      if (later.length > 0) return false;
      const [buyer] = await tx.select().from(school).where(eq(school.id, s.schoolId));
      if (!buyer || buyer.status !== 'active') return false;
      await changePlan(tx, seller, {
        schoolId: s.schoolId,
        planCode: s.pendingPlanCode ?? s.planCode,
        startsOn,
        today,
        coupon: null,
        userId: null,
        note: s.pendingPlanCode ? `Renewal, moved to ${s.pendingPlanCode}` : 'Renewal',
        source: 'renewal',
        dueOn: startsOn,
      });
      return true;
    });
    if (done) issued += 1;
  }
  return issued;
}

/**
 * Nightly (worker): a Pro year whose invoice is still unpaid UNPAID_GRACE_DAYS after its due
 * date is suspended, so the school falls back to Free. Recording the payment restores it.
 */
export async function suspendUnpaid(db: Db, today: string): Promise<number> {
  const rows = await db
    .select({ subId: schoolSubscription.id })
    .from(schoolSubscription)
    .innerJoin(invoice, eq(invoice.id, schoolSubscription.invoiceId))
    .where(
      and(
        eq(schoolSubscription.status, 'active'),
        eq(invoice.status, 'issued'),
        lte(invoice.dueOn, addDays(today, -UNPAID_GRACE_DAYS - 1)),
      ),
    );
  for (const r of rows) {
    await db
      .update(schoolSubscription)
      .set({ status: 'suspended', note: 'Unpaid invoice', updatedAt: new Date() })
      .where(eq(schoolSubscription.id, r.subId));
  }
  return rows.length;
}

/**
 * Sell a top-up credit pack (FR-NOT-07): an invoice of kind 'credits' from the price list in
 * force today. The credits arrive when it is paid (settleInvoice), valid from that day.
 */
export async function sellCreditPack(
  tx: Tx,
  seller: Seller,
  input: { schoolId: string; packId: string; today: string; userId: string | null },
) {
  const [pack] = await tx.select().from(creditPack).where(eq(creditPack.id, input.packId));
  if (
    !pack ||
    pack.status !== 'active' ||
    pack.validFrom > input.today ||
    (pack.validTo !== null && pack.validTo < input.today)
  ) {
    throw badRequest('That credit pack is not on sale today.');
  }
  const [buyer] = await tx.select().from(school).where(eq(school.id, input.schoolId));
  if (!buyer) throw new BillingError(404, 'not_found', 'School not found.');
  const registered = gstRegistered(seller);
  const gst = gstFor(pack.pricePaise, seller.state, buyer.state, registered);
  const [inv] = await tx
    .insert(invoice)
    .values({
      schoolId: buyer.id,
      invoiceNo: await nextInvoiceNo(tx, input.today),
      kind: 'credits',
      creditPackId: pack.id,
      description: `Attloc message credits: ${pack.credits.toLocaleString('en-IN')} credits, valid ${pack.validityMonths} months from payment`,
      listPricePaise: pack.pricePaise,
      taxablePaise: gst.taxable,
      cgstPaise: gst.cgst,
      sgstPaise: gst.sgst,
      igstPaise: gst.igst,
      totalPaise: gst.total,
      seller: {
        ...seller,
        gstin: registered ? seller.gstin!.trim() : null,
        gstRegistered: registered,
        gstIncluded: true,
        sac: '998315',
      },
      buyer: {
        name: buyer.name,
        address: [buyer.address, buyer.city, buyer.state, buyer.pincode].filter(Boolean).join(', '),
        gstin: buyer.gstin,
        state: buyer.state,
      },
      placeOfSupply: buyer.state,
      issuedOn: input.today,
      dueOn: addDays(input.today, 15),
      createdBy: input.userId,
      updatedBy: input.userId,
    })
    .returning();
  return inv!;
}

/**
 * Everything that follows an invoice being paid: a suspended plan year comes back, and a
 * top-up pack's credits are added (once).
 */
export async function settleInvoice(tx: Tx, invoiceId: string, paidOn: string, userId: string) {
  await restorePaidYear(tx, invoiceId, userId);
  const [inv] = await tx.select().from(invoice).where(eq(invoice.id, invoiceId));
  if (inv?.kind !== 'credits' || !inv.creditPackId) return;
  const [pack] = await tx.select().from(creditPack).where(eq(creditPack.id, inv.creditPackId));
  if (!pack) return;
  await addCreditLot(tx, {
    schoolId: inv.schoolId,
    kind: 'topup',
    credits: pack.credits,
    from: paidOn,
    months: pack.validityMonths,
    invoiceId: inv.id,
    note: inv.invoiceNo,
    userId,
  });
}

/** When an invoice is paid, a year suspended for that invoice comes back. */
export async function restorePaidYear(tx: Tx, invoiceId: string, userId: string) {
  await tx
    .update(schoolSubscription)
    .set({ status: 'active', updatedAt: new Date(), updatedBy: userId })
    .where(
      and(eq(schoolSubscription.invoiceId, invoiceId), eq(schoolSubscription.status, 'suspended')),
    );
}

export interface InvoiceCorrection {
  invoiceId: string;
  reason: string;
  /** Also end the plan year the invoice paid for (e.g. it was given in error). */
  endPlan: boolean;
  today: string;
  userId: string;
}

async function endYearOf(tx: Tx, invoiceId: string, userId: string, reason: string) {
  await tx
    .update(schoolSubscription)
    .set({ status: 'cancelled', note: reason, updatedAt: new Date(), updatedBy: userId })
    .where(eq(schoolSubscription.invoiceId, invoiceId));
}

/** An unpaid invoice issued by mistake is cancelled (it keeps its number). */
export async function cancelInvoice(tx: Tx, c: InvoiceCorrection) {
  const [inv] = await tx.select().from(invoice).where(eq(invoice.id, c.invoiceId)).for('update');
  if (!inv) throw new BillingError(404, 'not_found', 'Invoice not found.');
  if (inv.kind === 'credit_note') throw badRequest('A credit note cannot be cancelled.');
  if (inv.status === 'paid') throw badRequest('This invoice is paid: issue a credit note instead.');
  if (inv.status === 'cancelled') throw badRequest('This invoice is already cancelled.');
  await tx
    .update(invoice)
    .set({ status: 'cancelled', updatedAt: new Date(), updatedBy: c.userId })
    .where(eq(invoice.id, inv.id));
  if (c.endPlan) await endYearOf(tx, inv.id, c.userId, c.reason);
  return inv;
}

/**
 * A paid invoice is corrected only by a credit note for its full amount (FR-BIL-03): a new
 * document in its own series, with the same tax split, pointing at the invoice it corrects.
 */
export async function issueCreditNote(tx: Tx, c: InvoiceCorrection) {
  const [inv] = await tx.select().from(invoice).where(eq(invoice.id, c.invoiceId)).for('update');
  if (!inv) throw new BillingError(404, 'not_found', 'Invoice not found.');
  if (inv.kind === 'credit_note') throw badRequest('This is already a credit note.');
  if (inv.status !== 'paid')
    throw badRequest('Only a paid invoice needs a credit note; cancel an unpaid one.');
  const [earlier] = await tx
    .select({ id: invoice.id })
    .from(invoice)
    .where(and(eq(invoice.correctsInvoiceId, inv.id), eq(invoice.kind, 'credit_note')));
  if (earlier) throw badRequest('This invoice already has a credit note.');
  const [note] = await tx
    .insert(invoice)
    .values({
      schoolId: inv.schoolId,
      invoiceNo: await nextInvoiceNo(tx, c.today, 'CN'),
      kind: 'credit_note',
      correctsInvoiceId: inv.id,
      description: `Credit note against invoice ${inv.invoiceNo}: ${c.reason}`,
      planCode: inv.planCode,
      periodFrom: inv.periodFrom,
      periodTo: inv.periodTo,
      // Invoices before CHG-20 added GST on top of the taxable value; later ones include it.
      listPricePaise: (inv.seller as { gstIncluded?: boolean }).gstIncluded
        ? inv.totalPaise
        : inv.taxablePaise,
      taxablePaise: inv.taxablePaise,
      cgstPaise: inv.cgstPaise,
      sgstPaise: inv.sgstPaise,
      igstPaise: inv.igstPaise,
      totalPaise: inv.totalPaise,
      seller: inv.seller,
      buyer: inv.buyer,
      placeOfSupply: inv.placeOfSupply,
      issuedOn: c.today,
      dueOn: c.today,
      // Nothing to collect: the amount is owed back to the school (refund outside the app).
      status: 'paid',
      paidOn: c.today,
      createdBy: c.userId,
      updatedBy: c.userId,
    })
    .returning();
  if (c.endPlan) await endYearOf(tx, inv.id, c.userId, c.reason);
  return note!;
}
