import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  index,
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
