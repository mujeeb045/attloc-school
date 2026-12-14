import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { auditColumns, id, tenantPolicies } from './common.js';
import { school, userAccount } from './platform.js';
import { academicYear, schoolClass } from './setup.js';
import { student } from './students.js';

/*
 * Fees and the student ledger (WBS 1.4.4, data model §7, FR-FEE-01 to 08 and 12).
 * Money is whole paise in bigint columns. The ledger is the source of truth: every due, late
 * fee, concession, payment, cancellation and refund writes one ledger_entry, entries are
 * never changed (the runtime roles have no UPDATE or DELETE on it), and a mistake is fixed
 * by a reversing entry. student_due keeps running paid and concession totals in step with
 * the ledger, in the same transaction, so dues screens do not have to sum the ledger.
 * Unpaid dues are never moved between years: they stay open, so a student's balance (the
 * ledger total) carries into the next year by itself and dues screens show them as earlier.
 */

const schoolRef = () =>
  uuid('school_id')
    .notNull()
    .references(() => school.id);
const paise = (name: string) => bigint(name, { mode: 'number' });

export const feeHeadKind = pgEnum('fee_head_kind', [
  'tuition',
  'admission',
  'transport',
  'exam',
  'other',
]);
export const feeFrequency = pgEnum('fee_frequency', [
  'one_time',
  'monthly',
  'quarterly',
  'term',
  'half_yearly',
  'annual',
]);
export const feeAppliesTo = pgEnum('fee_applies_to', ['all', 'new_admissions', 'opted_in']);
export const feeStructureStatus = pgEnum('fee_structure_status', ['draft', 'published']);
export const lateFeeKind = pgEnum('late_fee_kind', ['fixed', 'per_day']);
export const dueStatus = pgEnum('due_status', ['open', 'part_paid', 'paid', 'waived', 'cancelled']);
export const concessionKind = pgEnum('concession_kind', ['amount', 'percent']);
export const paymentMode = pgEnum('payment_mode', [
  'cash',
  'cheque',
  'upi',
  'bank_transfer',
  'online',
]);
export const paymentStatus = pgEnum('payment_status', ['completed', 'cancelled']);
export const receiptStatus = pgEnum('receipt_status', ['issued', 'cancelled']);
export const ledgerEntryType = pgEnum('ledger_entry_type', [
  'opening_balance',
  'due',
  'due_cancel',
  'late_fee',
  'late_fee_waiver',
  'concession',
  'concession_cancel',
  'payment',
  'payment_cancel',
  'refund',
]);

export const feeHead = pgTable(
  'fee_head',
  {
    id: id(),
    schoolId: schoolRef(),
    name: text('name').notNull(),
    kind: feeHeadKind('kind').notNull().default('other'),
    status: text('status').notNull().default('active'),
    sortOrder: integer('sort_order').notNull().default(0),
    ...auditColumns(),
  },
  (t) => [
    unique('fee_head_school_id_key').on(t.schoolId, t.id),
    uniqueIndex('fee_head_name_key').on(t.schoolId, sql`lower(${t.name})`),
    ...tenantPolicies(),
  ],
).enableRLS();

/** One structure per class and year (the design allows more; the MMP screens use one). */
export const feeStructure = pgTable(
  'fee_structure',
  {
    id: id(),
    schoolId: schoolRef(),
    academicYearId: uuid('academic_year_id').notNull(),
    classId: uuid('class_id').notNull(),
    name: text('name').notNull(),
    status: feeStructureStatus('status').notNull().default('draft'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    ...auditColumns(),
  },
  (t) => [
    unique('fee_structure_school_id_key').on(t.schoolId, t.id),
    uniqueIndex('fee_structure_year_class_key').on(t.academicYearId, t.classId),
    foreignKey({
      name: 'fee_structure_year_fk',
      columns: [t.schoolId, t.academicYearId],
      foreignColumns: [academicYear.schoolId, academicYear.id],
    }),
    foreignKey({
      name: 'fee_structure_class_fk',
      columns: [t.schoolId, t.classId],
      foreignColumns: [schoolClass.schoolId, schoolClass.id],
    }),
    ...tenantPolicies(),
  ],
).enableRLS();

/** One row per instalment: the screen expands a head's frequency into dated rows. */
export const feeStructureItem = pgTable(
  'fee_structure_item',
  {
    id: id(),
    schoolId: schoolRef(),
    feeStructureId: uuid('fee_structure_id').notNull(),
    feeHeadId: uuid('fee_head_id').notNull(),
    frequency: feeFrequency('frequency').notNull(),
    appliesTo: feeAppliesTo('applies_to').notNull().default('all'),
    instalmentLabel: text('instalment_label').notNull(),
    dueOn: date('due_on').notNull(),
    amountPaise: paise('amount_paise').notNull(),
    ...auditColumns(),
  },
  (t) => [
    unique('fee_structure_item_school_id_key').on(t.schoolId, t.id),
    index('fee_structure_item_structure_idx').on(t.feeStructureId),
    foreignKey({
      name: 'fee_structure_item_structure_fk',
      columns: [t.schoolId, t.feeStructureId],
      foreignColumns: [feeStructure.schoolId, feeStructure.id],
    }),
    foreignKey({
      name: 'fee_structure_item_head_fk',
      columns: [t.schoolId, t.feeHeadId],
      foreignColumns: [feeHead.schoolId, feeHead.id],
    }),
    check('fee_structure_item_amount_check', sql`amount_paise >= 0`),
    ...tenantPolicies(),
  ],
).enableRLS();

/** Students who take an optional head such as transport (applies_to = opted_in). */
export const studentFeeOption = pgTable(
  'student_fee_option',
  {
    id: id(),
    schoolId: schoolRef(),
    studentId: uuid('student_id').notNull(),
    academicYearId: uuid('academic_year_id').notNull(),
    feeHeadId: uuid('fee_head_id').notNull(),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date'),
    ...auditColumns(),
  },
  (t) => [
    index('student_fee_option_student_idx').on(t.studentId, t.academicYearId),
    foreignKey({
      name: 'student_fee_option_student_fk',
      columns: [t.schoolId, t.studentId],
      foreignColumns: [student.schoolId, student.id],
    }),
    foreignKey({
      name: 'student_fee_option_head_fk',
      columns: [t.schoolId, t.feeHeadId],
      foreignColumns: [feeHead.schoolId, feeHead.id],
    }),
    ...tenantPolicies(),
  ],
).enableRLS();

export const lateFeeRule = pgTable(
  'late_fee_rule',
  {
    id: id(),
    schoolId: schoolRef(),
    feeStructureId: uuid('fee_structure_id').notNull(),
    kind: lateFeeKind('kind').notNull(),
    amountPaise: paise('amount_paise').notNull(),
    graceDays: integer('grace_days').notNull().default(0),
    maxPaise: paise('max_paise'),
    ...auditColumns(),
  },
  (t) => [
    uniqueIndex('late_fee_rule_structure_key').on(t.feeStructureId),
    foreignKey({
      name: 'late_fee_rule_structure_fk',
      columns: [t.schoolId, t.feeStructureId],
      foreignColumns: [feeStructure.schoolId, feeStructure.id],
    }),
    ...tenantPolicies(),
  ],
).enableRLS();

/** What a student owes, one row per instalment (FR-FEE-03). */
export const studentDue = pgTable(
  'student_due',
  {
    id: id(),
    schoolId: schoolRef(),
    studentId: uuid('student_id').notNull(),
    academicYearId: uuid('academic_year_id').notNull(),
    feeStructureItemId: uuid('fee_structure_item_id'),
    feeHeadId: uuid('fee_head_id'),
    label: text('label').notNull(),
    dueOn: date('due_on').notNull(),
    amountPaise: paise('amount_paise').notNull(),
    paidPaise: paise('paid_paise').notNull().default(0),
    concessionPaise: paise('concession_paise').notNull().default(0),
    lateFeePaise: paise('late_fee_paise').notNull().default(0),
    /** The office waived the late fee: it is not charged again on this due. */
    lateFeeWaived: boolean('late_fee_waived').notNull().default(false),
    status: dueStatus('status').notNull().default('open'),
    ...auditColumns(),
  },
  (t) => [
    unique('student_due_school_id_key').on(t.schoolId, t.id),
    index('student_due_student_idx').on(t.studentId, t.academicYearId),
    index('student_due_open_idx')
      .on(t.schoolId, t.dueOn)
      .where(sql`${t.status} in ('open', 'part_paid')`),
    // A structure instalment becomes at most one due per student.
    uniqueIndex('student_due_item_key')
      .on(t.studentId, t.feeStructureItemId)
      .where(sql`${t.feeStructureItemId} is not null`),
    foreignKey({
      name: 'student_due_student_fk',
      columns: [t.schoolId, t.studentId],
      foreignColumns: [student.schoolId, student.id],
    }),
    foreignKey({
      name: 'student_due_year_fk',
      columns: [t.schoolId, t.academicYearId],
      foreignColumns: [academicYear.schoolId, academicYear.id],
    }),
    foreignKey({
      name: 'student_due_item_fk',
      columns: [t.schoolId, t.feeStructureItemId],
      foreignColumns: [feeStructureItem.schoolId, feeStructureItem.id],
    }),
    check(
      'student_due_totals_check',
      sql`paid_paise + concession_paise <= amount_paise + late_fee_paise`,
    ),
    ...tenantPolicies(),
  ],
).enableRLS();

export const concession = pgTable(
  'concession',
  {
    id: id(),
    schoolId: schoolRef(),
    studentId: uuid('student_id').notNull(),
    studentDueId: uuid('student_due_id').notNull(),
    kind: concessionKind('kind').notNull(),
    value: integer('value').notNull(),
    amountPaise: paise('amount_paise').notNull(),
    reason: text('reason').notNull(),
    approvedBy: uuid('approved_by').references(() => userAccount.id),
    status: text('status').notNull().default('active'),
    ...auditColumns(),
  },
  (t) => [
    index('concession_student_idx').on(t.studentId),
    foreignKey({
      name: 'concession_due_fk',
      columns: [t.schoolId, t.studentDueId],
      foreignColumns: [studentDue.schoolId, studentDue.id],
    }),
    ...tenantPolicies(),
  ],
).enableRLS();

export const payment = pgTable(
  'payment',
  {
    id: id(),
    schoolId: schoolRef(),
    studentId: uuid('student_id').notNull(),
    mode: paymentMode('mode').notNull(),
    amountPaise: paise('amount_paise').notNull(),
    /** Online only, paid by the parent when the school passes gateway charges on (CHG-19). */
    convenienceFeePaise: paise('convenience_fee_paise').notNull().default(0),
    paidOn: date('paid_on').notNull(),
    reference: text('reference'),
    note: text('note'),
    paymentOrderId: uuid('payment_order_id'),
    status: paymentStatus('status').notNull().default('completed'),
    cancelReason: text('cancel_reason'),
    cancelledBy: uuid('cancelled_by').references(() => userAccount.id),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    ...auditColumns(),
  },
  (t) => [
    unique('payment_school_id_key').on(t.schoolId, t.id),
    index('payment_student_idx').on(t.studentId),
    index('payment_paid_on_idx').on(t.schoolId, t.paidOn),
    foreignKey({
      name: 'payment_student_fk',
      columns: [t.schoolId, t.studentId],
      foreignColumns: [student.schoolId, student.id],
    }),
    check('payment_amount_check', sql`amount_paise > 0`),
    ...tenantPolicies(),
  ],
).enableRLS();

export const paymentAllocation = pgTable(
  'payment_allocation',
  {
    id: id(),
    schoolId: schoolRef(),
    paymentId: uuid('payment_id').notNull(),
    studentDueId: uuid('student_due_id').notNull(),
    amountPaise: paise('amount_paise').notNull(),
    ...auditColumns(),
  },
  (t) => [
    index('payment_allocation_payment_idx').on(t.paymentId),
    index('payment_allocation_due_idx').on(t.studentDueId),
    foreignKey({
      name: 'payment_allocation_payment_fk',
      columns: [t.schoolId, t.paymentId],
      foreignColumns: [payment.schoolId, payment.id],
    }),
    foreignKey({
      name: 'payment_allocation_due_fk',
      columns: [t.schoolId, t.studentDueId],
      foreignColumns: [studentDue.schoolId, studentDue.id],
    }),
    ...tenantPolicies(),
  ],
).enableRLS();

/** Locked inside the payment transaction, so receipt numbers never skip or repeat. */
export const receiptCounter = pgTable(
  'receipt_counter',
  {
    id: id(),
    schoolId: schoolRef(),
    academicYearId: uuid('academic_year_id').notNull(),
    lastNo: integer('last_no').notNull().default(0),
    ...auditColumns(),
  },
  (t) => [
    uniqueIndex('receipt_counter_year_key').on(t.schoolId, t.academicYearId),
    ...tenantPolicies(),
  ],
).enableRLS();

export const receipt = pgTable(
  'receipt',
  {
    id: id(),
    schoolId: schoolRef(),
    academicYearId: uuid('academic_year_id').notNull(),
    receiptNo: integer('receipt_no').notNull(),
    displayNo: text('display_no').notNull(),
    paymentId: uuid('payment_id').notNull(),
    fileId: uuid('file_id'),
    status: receiptStatus('status').notNull().default('issued'),
    ...auditColumns(),
  },
  (t) => [
    uniqueIndex('receipt_no_key').on(t.schoolId, t.academicYearId, t.receiptNo),
    uniqueIndex('receipt_payment_key').on(t.paymentId),
    foreignKey({
      name: 'receipt_payment_fk',
      columns: [t.schoolId, t.paymentId],
      foreignColumns: [payment.schoolId, payment.id],
    }),
    ...tenantPolicies(),
  ],
).enableRLS();

export const refund = pgTable(
  'refund',
  {
    id: id(),
    schoolId: schoolRef(),
    paymentId: uuid('payment_id').notNull(),
    amountPaise: paise('amount_paise').notNull(),
    mode: paymentMode('mode').notNull(),
    reason: text('reason').notNull(),
    refundedOn: date('refunded_on').notNull(),
    ...auditColumns(),
  },
  (t) => [
    foreignKey({
      name: 'refund_payment_fk',
      columns: [t.schoolId, t.paymentId],
      foreignColumns: [payment.schoolId, payment.id],
    }),
    ...tenantPolicies(),
  ],
).enableRLS();

/** Append-only (FR-FEE-06, NFR-12): migration 0016 removes UPDATE and DELETE. */
export const ledgerEntry = pgTable(
  'ledger_entry',
  {
    id: id(),
    schoolId: schoolRef(),
    studentId: uuid('student_id').notNull(),
    academicYearId: uuid('academic_year_id').notNull(),
    entryType: ledgerEntryType('entry_type').notNull(),
    debitPaise: paise('debit_paise').notNull().default(0),
    creditPaise: paise('credit_paise').notNull().default(0),
    sourceTable: text('source_table').notNull(),
    sourceId: uuid('source_id').notNull(),
    reversesEntryId: uuid('reverses_entry_id'),
    narration: text('narration').notNull(),
    postedOn: date('posted_on').notNull(),
    postedAt: timestamp('posted_at', { withTimezone: true }).notNull().defaultNow(),
    postedBy: uuid('posted_by'),
  },
  (t) => [
    index('ledger_entry_student_idx').on(t.studentId, t.postedAt),
    index('ledger_entry_source_idx').on(t.sourceTable, t.sourceId),
    foreignKey({
      name: 'ledger_entry_student_fk',
      columns: [t.schoolId, t.studentId],
      foreignColumns: [student.schoolId, student.id],
    }),
    check(
      'ledger_entry_one_side_check',
      sql`debit_paise >= 0 AND credit_paise >= 0 AND (debit_paise = 0) <> (credit_paise = 0)`,
    ),
    ...tenantPolicies(),
  ],
).enableRLS();
