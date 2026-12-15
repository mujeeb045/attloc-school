import {
  date,
  foreignKey,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { dayPart } from './attendance.js';
import { auditColumns, id, tenantPolicies } from './common.js';
import { school, userAccount } from './platform.js';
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
