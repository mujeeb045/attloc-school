import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  foreignKey,
  index,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { dayPart } from './attendance.js';
import { auditColumns, id, tenantPolicies } from './common.js';
import { school, userAccount } from './platform.js';
import { section } from './setup.js';
import { staffMember } from './staff.js';
import { student } from './students.js';

/*
 * Student leave (WBS 1.4.5, FR-ATT-07, CHG-11, CHG-16): a parent applies for a day or a
 * range (half days for a single day only); the class teacher or an Admin decides. Approved
 * days become Leave marks and send no absence alert.
 */

const schoolRef = () =>
  uuid('school_id')
    .notNull()
    .references(() => school.id);

export const leaveStatus = pgEnum('leave_status', [
  'waiting',
  'approved',
  'rejected',
  'cancelled',
  'recorded',
]);
export const appliedVia = pgEnum('applied_via', ['app', 'web', 'office']);

export const studentLeaveRequest = pgTable(
  'student_leave_request',
  {
    id: id(),
    schoolId: schoolRef(),
    studentId: uuid('student_id').notNull(),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date').notNull(),
    dayPart: dayPart('day_part').notNull().default('full'),
    reason: text('reason').notNull(),
    attachmentFileId: uuid('attachment_file_id'),
    appliedByUserId: uuid('applied_by_user_id').references(() => userAccount.id),
    appliedVia: appliedVia('applied_via').notNull(),
    status: leaveStatus('status').notNull().default('waiting'),
    decidedBy: uuid('decided_by').references(() => userAccount.id),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionNote: text('decision_note'),
    ...auditColumns(),
  },
  (t) => [
    unique('student_leave_request_school_id_key').on(t.schoolId, t.id),
    index('student_leave_request_student_idx').on(t.studentId, t.fromDate),
    index('student_leave_request_status_idx').on(t.schoolId, t.status),
    foreignKey({
      name: 'student_leave_request_student_fk',
      columns: [t.schoolId, t.studentId],
      foreignColumns: [student.schoolId, student.id],
    }),
    ...tenantPolicies(),
  ],
).enableRLS();

/*
 * Staff leave (FR-ATT-08, CHG-11, CHG-16): leave types and yearly balances set per school;
 * staff apply and an Admin decides (nobody decides their own; a lone Admin's own leave is
 * recorded at once). Days over the balance become loss of pay. A cover teacher can mark
 * the class teacher's section while they are away.
 */

export const leaveTypeStatus = pgEnum('leave_type_status', ['active', 'off']);

export const leaveType = pgTable(
  'leave_type',
  {
    id: id(),
    schoolId: schoolRef(),
    name: text('name').notNull(),
    code: text('code').notNull(),
    daysPerYear: numeric('days_per_year', { precision: 5, scale: 1, mode: 'number' })
      .notNull()
      .default(0),
    carryForwardMax: numeric('carry_forward_max', { precision: 5, scale: 1, mode: 'number' })
      .notNull()
      .default(0),
    paid: boolean('paid').notNull().default(true),
    halfDayAllowed: boolean('half_day_allowed').notNull().default(true),
    status: leaveTypeStatus('status').notNull().default('active'),
    ...auditColumns(),
  },
  (t) => [
    unique('leave_type_school_id_key').on(t.schoolId, t.id),
    uniqueIndex('leave_type_code_key').on(t.schoolId, sql`lower(${t.code})`),
    ...tenantPolicies(),
  ],
).enableRLS();

export const leaveBalance = pgTable(
  'leave_balance',
  {
    id: id(),
    schoolId: schoolRef(),
    staffMemberId: uuid('staff_member_id').notNull(),
    leaveTypeId: uuid('leave_type_id').notNull(),
    leaveYearStart: date('leave_year_start').notNull(),
    entitled: numeric('entitled', { precision: 5, scale: 1, mode: 'number' }).notNull(),
    carriedForward: numeric('carried_forward', { precision: 5, scale: 1, mode: 'number' })
      .notNull()
      .default(0),
    used: numeric('used', { precision: 5, scale: 1, mode: 'number' }).notNull().default(0),
    adjusted: numeric('adjusted', { precision: 5, scale: 1, mode: 'number' }).notNull().default(0),
    ...auditColumns(),
  },
  (t) => [
    unique('leave_balance_school_id_key').on(t.schoolId, t.id),
    uniqueIndex('leave_balance_key').on(t.staffMemberId, t.leaveTypeId, t.leaveYearStart),
    foreignKey({
      name: 'leave_balance_staff_fk',
      columns: [t.schoolId, t.staffMemberId],
      foreignColumns: [staffMember.schoolId, staffMember.id],
    }),
    foreignKey({
      name: 'leave_balance_type_fk',
      columns: [t.schoolId, t.leaveTypeId],
      foreignColumns: [leaveType.schoolId, leaveType.id],
    }),
    ...tenantPolicies(),
  ],
).enableRLS();

export const leaveBalanceAdjustment = pgTable(
  'leave_balance_adjustment',
  {
    id: id(),
    schoolId: schoolRef(),
    leaveBalanceId: uuid('leave_balance_id').notNull(),
    days: numeric('days', { precision: 5, scale: 1, mode: 'number' }).notNull(),
    reason: text('reason').notNull(),
    adjustedBy: uuid('adjusted_by').references(() => userAccount.id),
    adjustedAt: timestamp('adjusted_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'leave_balance_adjustment_balance_fk',
      columns: [t.schoolId, t.leaveBalanceId],
      foreignColumns: [leaveBalance.schoolId, leaveBalance.id],
    }),
    ...tenantPolicies(),
  ],
).enableRLS();

export const staffLeaveRequest = pgTable(
  'staff_leave_request',
  {
    id: id(),
    schoolId: schoolRef(),
    staffMemberId: uuid('staff_member_id').notNull(),
    leaveTypeId: uuid('leave_type_id').notNull(),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date').notNull(),
    dayPart: dayPart('day_part').notNull().default('full'),
    days: numeric('days', { precision: 5, scale: 1, mode: 'number' }).notNull(),
    reason: text('reason').notNull(),
    attachmentFileId: uuid('attachment_file_id'),
    status: leaveStatus('status').notNull().default('waiting'),
    appliedByUserId: uuid('applied_by_user_id').references(() => userAccount.id),
    approverUserId: uuid('approver_user_id').references(() => userAccount.id),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionNote: text('decision_note'),
    lossOfPayDays: numeric('loss_of_pay_days', { precision: 5, scale: 1, mode: 'number' })
      .notNull()
      .default(0),
    ...auditColumns(),
  },
  (t) => [
    unique('staff_leave_request_school_id_key').on(t.schoolId, t.id),
    index('staff_leave_request_staff_idx').on(t.staffMemberId, t.fromDate),
    index('staff_leave_request_status_idx').on(t.schoolId, t.status),
    foreignKey({
      name: 'staff_leave_request_staff_fk',
      columns: [t.schoolId, t.staffMemberId],
      foreignColumns: [staffMember.schoolId, staffMember.id],
    }),
    foreignKey({
      name: 'staff_leave_request_type_fk',
      columns: [t.schoolId, t.leaveTypeId],
      foreignColumns: [leaveType.schoolId, leaveType.id],
    }),
    ...tenantPolicies(),
  ],
).enableRLS();

/** A teacher who may mark a section's attendance for some days instead of its class teacher. */
export const sectionCover = pgTable(
  'section_cover',
  {
    id: id(),
    schoolId: schoolRef(),
    sectionId: uuid('section_id').notNull(),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date').notNull(),
    coverMembershipId: uuid('cover_membership_id').notNull(),
    staffLeaveRequestId: uuid('staff_leave_request_id'),
    assignedBy: uuid('assigned_by').references(() => userAccount.id),
    ...auditColumns(),
  },
  (t) => [
    index('section_cover_section_idx').on(t.sectionId, t.fromDate),
    index('section_cover_member_idx').on(t.coverMembershipId, t.fromDate),
    foreignKey({
      name: 'section_cover_section_fk',
      columns: [t.schoolId, t.sectionId],
      foreignColumns: [section.schoolId, section.id],
    }),
    foreignKey({
      name: 'section_cover_leave_fk',
      columns: [t.schoolId, t.staffLeaveRequestId],
      foreignColumns: [staffLeaveRequest.schoolId, staffLeaveRequest.id],
    }),
    ...tenantPolicies(),
  ],
).enableRLS();
