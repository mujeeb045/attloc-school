import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  index,
  jsonb,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { auditColumns, id, tenantPolicies } from './common.js';
import { school, userAccount } from './platform.js';

/*
 * Plans and subscriptions (WBS 1.4.7, FR-BIL-01 to 07, CHG-04, CHG-15). The tiers and their
 * dated prices are platform tables that only the Super Admin changes; each school has one
 * subscription row in force at a time. No row in force means the Free plan.
 */

const paise = (name: string) => integer(name);

export const planStatus = pgEnum('plan_status', ['active', 'retired']);

export const plan = pgTable('plan', {
  code: text('code').primaryKey(),
  name: text('name').notNull(),
  studentLimit: integer('student_limit').notNull(),
  /** Pro features: automatic alerts and reminders, WhatsApp/SMS/email, online fee payment. */
  isPro: boolean('is_pro').notNull().default(false),
  sortOrder: integer('sort_order').notNull().default(0),
  status: planStatus('status').notNull().default('active'),
});

/** Dated price list: a new price applies to new invoices only (FR-BIL-07). */
export const planPrice = pgTable(
  'plan_price',
  {
    id: id(),
    planCode: text('plan_code')
      .notNull()
      .references(() => plan.code),
    validFrom: date('valid_from').notNull(),
    validTo: date('valid_to'),
    yearlyPricePaise: paise('yearly_price_paise').notNull(),
    monthlyCredits: integer('monthly_credits').notNull().default(0),
    reason: text('reason'),
    createdBy: uuid('created_by').references(() => userAccount.id),
    confirmedByOtpAt: timestamp('confirmed_by_otp_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('plan_price_plan_idx').on(t.planCode, t.validFrom)],
);

export const creditPack = pgTable('credit_pack', {
  id: id(),
  credits: integer('credits').notNull(),
  pricePaise: paise('price_paise').notNull(),
  validityMonths: integer('validity_months').notNull().default(12),
  validFrom: date('valid_from').notNull(),
  validTo: date('valid_to'),
  status: planStatus('status').notNull().default('active'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const offerKind = pgEnum('offer_kind', ['percent', 'amount']);
export const offerStatus = pgEnum('offer_status', ['draft', 'active', 'ended']);

export const offer = pgTable(
  'offer',
  {
    id: id(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    kind: offerKind('kind').notNull(),
    /** Percent (25 = 25%) or paise off. */
    value: integer('value').notNull(),
    firstYearOnly: boolean('first_year_only').notNull().default(true),
    appliesToPlans: text('applies_to_plans')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    newSchoolsOnly: boolean('new_schools_only').notNull().default(false),
    couponCode: text('coupon_code'),
    validFrom: date('valid_from').notNull(),
    validTo: date('valid_to'),
    maxUses: integer('max_uses'),
    usedCount: integer('used_count').notNull().default(0),
    status: offerStatus('status').notNull().default('draft'),
    createdBy: uuid('created_by').references(() => userAccount.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('offer_code_key').on(t.code)],
);

export const subscriptionStatus = pgEnum('subscription_status', [
  'trial',
  'active',
  'expired',
  'cancelled',
  'suspended',
]);
export const subscriptionSource = pgEnum('subscription_source', [
  'signup',
  'trial',
  'upgrade',
  'downgrade',
  'pilot',
  'renewal',
  'granted',
]);

export const schoolSubscription = pgTable(
  'school_subscription',
  {
    id: id(),
    schoolId: uuid('school_id')
      .notNull()
      .references(() => school.id),
    planCode: text('plan_code')
      .notNull()
      .references(() => plan.code),
    status: subscriptionStatus('status').notNull(),
    startsOn: date('starts_on').notNull(),
    endsOn: date('ends_on').notNull(),
    pricePaise: paise('price_paise').notNull().default(0),
    offerId: uuid('offer_id'),
    discountPaise: paise('discount_paise').notNull().default(0),
    invoiceId: uuid('invoice_id'),
    source: subscriptionSource('source').notNull(),
    pendingPlanCode: text('pending_plan_code'),
    note: text('note'),
    ...auditColumns(),
  },
  (t) => [index('school_subscription_school_idx').on(t.schoolId, t.endsOn), ...tenantPolicies()],
).enableRLS();

export const invoiceKind = pgEnum('invoice_kind', ['subscription', 'credits', 'credit_note']);
export const invoiceStatus = pgEnum('invoice_status', ['issued', 'paid', 'cancelled']);

/**
 * Our tax invoices to schools (FR-BIL-03). GST 18%: CGST + SGST when the school is in our
 * registered state, IGST otherwise. Seller details are copied in when issued, so an invoice
 * never changes after the fact; a paid invoice is corrected only by a credit note.
 */
export const invoice = pgTable(
  'invoice',
  {
    id: id(),
    schoolId: uuid('school_id')
      .notNull()
      .references(() => school.id),
    invoiceNo: text('invoice_no').notNull(),
    kind: invoiceKind('kind').notNull(),
    correctsInvoiceId: uuid('corrects_invoice_id'),
    description: text('description').notNull(),
    planCode: text('plan_code'),
    /** For a top-up invoice: the pack sold, whose credits arrive when it is paid. */
    creditPackId: uuid('credit_pack_id'),
    periodFrom: date('period_from'),
    periodTo: date('period_to'),
    listPricePaise: paise('list_price_paise').notNull(),
    offerId: uuid('offer_id'),
    discountPaise: paise('discount_paise').notNull().default(0),
    prorataCreditPaise: paise('prorata_credit_paise').notNull().default(0),
    taxablePaise: paise('taxable_paise').notNull(),
    cgstPaise: paise('cgst_paise').notNull().default(0),
    sgstPaise: paise('sgst_paise').notNull().default(0),
    igstPaise: paise('igst_paise').notNull().default(0),
    totalPaise: paise('total_paise').notNull(),
    seller: jsonb('seller').notNull(),
    buyer: jsonb('buyer').notNull(),
    placeOfSupply: text('place_of_supply'),
    issuedOn: date('issued_on').notNull(),
    dueOn: date('due_on').notNull(),
    paidOn: date('paid_on'),
    status: invoiceStatus('status').notNull().default('issued'),
    ...auditColumns(),
  },
  (t) => [
    uniqueIndex('invoice_no_key').on(t.invoiceNo),
    index('invoice_school_idx').on(t.schoolId, t.issuedOn),
    ...tenantPolicies(),
  ],
).enableRLS();

/** Our invoice series per financial year (April to March). Platform table. */
export const invoiceCounter = pgTable('invoice_counter', {
  financialYear: text('financial_year').primaryKey(),
  lastNo: integer('last_no').notNull().default(0),
});

export const billingPaymentStatus = pgEnum('billing_payment_status', [
  'pending',
  'paid',
  'failed',
  'refunded',
]);

/** Money a school paid us: online (FR-BIL-02, later) or recorded by a Super Admin. */
export const billingPayment = pgTable(
  'billing_payment',
  {
    id: id(),
    schoolId: uuid('school_id')
      .notNull()
      .references(() => school.id),
    invoiceId: uuid('invoice_id').notNull(),
    mode: text('mode').notNull(),
    reference: text('reference'),
    /** Online: the gateway order made when the school tapped Pay (status 'pending' until paid). */
    gatewayOrderId: text('gateway_order_id'),
    gatewayPaymentId: text('gateway_payment_id'),
    amountPaise: paise('amount_paise').notNull(),
    paidOn: date('paid_on').notNull(),
    status: billingPaymentStatus('status').notNull(),
    ...auditColumns(),
  },
  (t) => [
    index('billing_payment_invoice_idx').on(t.invoiceId),
    uniqueIndex('billing_payment_gateway_order_key').on(t.gatewayOrderId),
    ...tenantPolicies(),
  ],
).enableRLS();
