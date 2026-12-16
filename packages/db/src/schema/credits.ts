import { sql } from 'drizzle-orm';
import {
  date,
  foreignKey,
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
import { school } from './platform.js';

/*
 * Message credits (FR-NOT-07, CHG-05): one credit = one WhatsApp or SMS message. Pro plans
 * get a monthly bundle (used first, lapses at month end); top-up packs last 12 months; Attloc
 * may grant credits. Append-only: a "lot" row adds credits, a "use" row takes one or more
 * from a lot. A lot's balance = its credits minus its uses, while not expired.
 */

export const creditKind = pgEnum('credit_kind', ['bundle', 'topup', 'grant', 'use', 'refund']);

export const creditEntry = pgTable(
  'credit_entry',
  {
    id: id(),
    schoolId: uuid('school_id')
      .notNull()
      .references(() => school.id),
    kind: creditKind('kind').notNull(),
    /** Positive on lots and refunds, negative on uses. */
    credits: integer('credits').notNull(),
    /** For uses and refunds: the lot they come from or go back to. */
    lotId: uuid('lot_id'),
    /** Lots: last day the credits can be used. */
    expiresOn: date('expires_on'),
    /** Bundles: the month they are for (2027-01), one per school per month. */
    month: text('month'),
    messageId: uuid('message_id'),
    invoiceId: uuid('invoice_id'),
    note: text('note'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    ...auditColumns(),
  },
  (t) => [
    index('credit_entry_school_idx').on(t.schoolId, t.kind, t.expiresOn),
    index('credit_entry_lot_idx').on(t.lotId),
    uniqueIndex('credit_entry_bundle_key')
      .on(t.schoolId, t.month)
      .where(sql`${t.kind} = 'bundle'`),
    foreignKey({
      name: 'credit_entry_lot_fk',
      columns: [t.lotId],
      foreignColumns: [t.id],
    }),
    ...tenantPolicies(),
  ],
).enableRLS();
