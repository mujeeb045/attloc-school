import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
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
import { dayPart } from './attendance.js';
import { auditColumns, id, tenantPolicies } from './common.js';
import { staffLeaveRequest } from './leave.js';
import { school, userAccount } from './platform.js';
import { staffMember } from './staff.js';

/*
 * Staff attendance by QR (FR-ATT-09, CHG-12). The office PC or tablet signs in as a
 * display and shows a QR code that changes every 30 seconds. Staff scan it in the app on
 * their one registered phone, which signs the code with a key kept in the phone's secure
 * storage after a fingerprint or phone-lock check. Times are the server's. Every scan is
 * logged. The office sees the day, corrects with a reason, and downloads a monthly register.
 */

const schoolRef = () =>
  uuid('school_id')
    .notNull()
    .references(() => school.id);

export const checkinDisplayStatus = pgEnum('checkin_display_status', ['active', 'off']);

export const checkinDisplay = pgTable(
  'checkin_display',
  {
    id: id(),
    schoolId: schoolRef(),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull(),
    qrSecret: text('qr_secret').notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    status: checkinDisplayStatus('status').notNull().default('active'),
    ...auditColumns(),
  },
  (t) => [unique('checkin_display_school_id_key').on(t.schoolId, t.id), ...tenantPolicies()],
).enableRLS();

export const checkinDeviceStatus = pgEnum('checkin_device_status', [
  'pending_approval',
  'approved',
  'rejected',
  'replaced',
]);

/** A staff member's registered phone: the public half of the key its secure storage keeps. */
export const checkinDevice = pgTable(
  'checkin_device',
  {
    id: id(),
    schoolId: schoolRef(),
    staffMemberId: uuid('staff_member_id').notNull(),
    publicKey: text('public_key').notNull(),
    deviceName: text('device_name'),
    status: checkinDeviceStatus('status').notNull().default('pending_approval'),
    decidedBy: uuid('decided_by').references(() => userAccount.id),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...auditColumns(),
  },
  (t) => [
    unique('checkin_device_school_id_key').on(t.schoolId, t.id),
    uniqueIndex('checkin_device_one_approved_key')
      .on(t.staffMemberId)
      .where(sql`${t.status} = 'approved'`),
    foreignKey({
      name: 'checkin_device_staff_fk',
      columns: [t.schoolId, t.staffMemberId],
      foreignColumns: [staffMember.schoolId, staffMember.id],
    }),
    ...tenantPolicies(),
  ],
).enableRLS();

export const checkinResult = pgEnum('checkin_result', ['accepted', 'rejected']);

/** Every scan, accepted or not, kept so disputes and misuse can be checked. */
export const checkinEvent = pgTable(
  'checkin_event',
  {
    id: id(),
    schoolId: schoolRef(),
    staffMemberId: uuid('staff_member_id'),
    checkinDeviceId: uuid('checkin_device_id'),
    displayId: uuid('display_id'),
    qrWindow: bigint('qr_window', { mode: 'number' }),
    scannedAt: timestamp('scanned_at', { withTimezone: true }).notNull().defaultNow(),
    deviceVerified: boolean('device_verified').notNull().default(false),
    kind: text('kind'),
    result: checkinResult('result').notNull(),
    rejectReason: text('reject_reason'),
  },
  (t) => [index('checkin_event_staff_idx').on(t.staffMemberId, t.scannedAt), ...tenantPolicies()],
).enableRLS();

export const staffAttendanceStatus = pgEnum('staff_attendance_status', [
  'present',
  'late',
  'absent',
  'leave',
  'half_day_leave',
]);
export const staffAttendanceSource = pgEnum('staff_attendance_source', ['qr', 'office']);

export const staffAttendance = pgTable(
  'staff_attendance',
  {
    id: id(),
    schoolId: schoolRef(),
    staffMemberId: uuid('staff_member_id').notNull(),
    onDate: date('on_date').notNull(),
    status: staffAttendanceStatus('status').notNull(),
    dayPart: dayPart('day_part').notNull().default('full'),
    inAt: timestamp('in_at', { withTimezone: true }),
    outAt: timestamp('out_at', { withTimezone: true }),
    lateMinutes: integer('late_minutes').notNull().default(0),
    source: staffAttendanceSource('source').notNull(),
    markedBy: uuid('marked_by').references(() => userAccount.id),
    reason: text('reason'),
    note: text('note'),
    staffLeaveRequestId: uuid('staff_leave_request_id'),
    ...auditColumns(),
  },
  (t) => [
    unique('staff_attendance_school_id_key').on(t.schoolId, t.id),
    uniqueIndex('staff_attendance_day_key').on(t.staffMemberId, t.onDate),
    index('staff_attendance_date_idx').on(t.schoolId, t.onDate),
    foreignKey({
      name: 'staff_attendance_staff_fk',
      columns: [t.schoolId, t.staffMemberId],
      foreignColumns: [staffMember.schoolId, staffMember.id],
    }),
    foreignKey({
      name: 'staff_attendance_leave_fk',
      columns: [t.schoolId, t.staffLeaveRequestId],
      foreignColumns: [staffLeaveRequest.schoolId, staffLeaveRequest.id],
    }),
    ...tenantPolicies(),
  ],
).enableRLS();
