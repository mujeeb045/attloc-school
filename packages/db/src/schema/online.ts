import {
  bigint,
  boolean,
  foreignKey,
  index,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { auditColumns, id, tenantPolicies } from './common.js';
import { school, userAccount } from './platform.js';
import { student } from './students.js';

/*
 * Online fee payment by parents (FR-FEE-10/11, CHG-19; Pro). The school's money is
 * collected by a payment gateway into the school's own linked account. A payment order is
 * made when the parent taps Pay; the fee payment and receipt are recorded only when the
 * gateway confirms (from the parent's browser or the gateway's server call, whichever comes
 * first, exactly once).
 */

const paise = (name: string) => bigint(name, { mode: 'number' });

/** Who pays the gateway's charges (CHG-19). */
export const feeBearer = pgEnum('fee_bearer', ['school', 'parents', 'parents_cards_only']);

export const paymentSetting = pgTable(
  'payment_setting',
  {
    schoolId: uuid('school_id')
      .primaryKey()
      .references(() => school.id),
    onlineOn: boolean('online_on').notNull().default(false),
    feeBearer: feeBearer('fee_bearer').notNull().default('school'),
    /** The school's account at the gateway (e.g. a Razorpay linked account id). */
    gatewayAccountId: text('gateway_account_id'),
    ...auditColumns(),
  },
  () => [...tenantPolicies()],
).enableRLS();

export const payMethod = pgEnum('pay_method', ['upi', 'card', 'netbanking']);
export const paymentOrderStatus = pgEnum('payment_order_status', ['created', 'paid', 'failed']);

export const paymentOrder = pgTable(
  'payment_order',
  {
    id: id(),
    schoolId: uuid('school_id')
      .notNull()
      .references(() => school.id),
    studentId: uuid('student_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => userAccount.id),
    /** Fees being paid, split by due: [{ studentDueId, amountPaise }]. */
    allocations: jsonb('allocations')
      .notNull()
      .$type<{ studentDueId: string; amountPaise: number }[]>(),
    amountPaise: paise('amount_paise').notNull(),
    convenienceFeePaise: paise('convenience_fee_paise').notNull().default(0),
    /** Gateway charge the school covers: kept back from the transfer to the school. */
    gatewayFeePaise: paise('gateway_fee_paise').notNull().default(0),
    totalPaise: paise('total_paise').notNull(),
    method: payMethod('method').notNull(),
    gateway: text('gateway').notNull(),
    gatewayOrderId: text('gateway_order_id').notNull(),
    gatewayPaymentId: text('gateway_payment_id'),
    status: paymentOrderStatus('status').notNull().default('created'),
    error: text('error'),
    paymentId: uuid('payment_id'),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    ...auditColumns(),
  },
  (t) => [
    uniqueIndex('payment_order_gateway_key').on(t.gateway, t.gatewayOrderId),
    index('payment_order_school_idx').on(t.schoolId, t.createdAt),
    foreignKey({
      name: 'payment_order_student_fk',
      columns: [t.schoolId, t.studentId],
      foreignColumns: [student.schoolId, student.id],
    }),
    ...tenantPolicies(),
  ],
).enableRLS();
