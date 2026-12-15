import {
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
import { section } from './setup.js';
import { student } from './students.js';

/*
 * Student attendance (WBS 1.4.5, data model §8, FR-ATT-01 to 03). One row per section per
 * day, plus a mark only for each student who is not present: present is the default, so a
 * submitted day with no mark for a student means they were present.
 */

const schoolRef = () =>
  uuid('school_id')
    .notNull()
    .references(() => school.id);

export const attendanceDayStatus = pgEnum('attendance_day_status', ['open', 'submitted']);
export const attendanceMarkedAs = pgEnum('attendance_marked_as', [
  'class_teacher',
  'cover',
  'office',
]);
export const attendanceStatus = pgEnum('attendance_status', [
  'absent',
  'late',
  'leave',
  'half_day_leave',
]);
export const dayPart = pgEnum('day_part', ['full', 'first_half', 'second_half']);

export const attendanceDay = pgTable(
  'attendance_day',
  {
    id: id(),
    schoolId: schoolRef(),
    sectionId: uuid('section_id').notNull(),
    onDate: date('on_date').notNull(),
    status: attendanceDayStatus('status').notNull().default('open'),
    markedBy: uuid('marked_by').references(() => userAccount.id),
    markedAs: attendanceMarkedAs('marked_as'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    presentCount: integer('present_count').notNull().default(0),
    absentCount: integer('absent_count').notNull().default(0),
    lateCount: integer('late_count').notNull().default(0),
    leaveCount: integer('leave_count').notNull().default(0),
    ...auditColumns(),
  },
  (t) => [
    unique('attendance_day_school_id_key').on(t.schoolId, t.id),
    uniqueIndex('attendance_day_section_date_key').on(t.sectionId, t.onDate),
    index('attendance_day_date_idx').on(t.schoolId, t.onDate),
    foreignKey({
      name: 'attendance_day_section_fk',
      columns: [t.schoolId, t.sectionId],
      foreignColumns: [section.schoolId, section.id],
    }),
    ...tenantPolicies(),
  ],
).enableRLS();

export const attendanceMark = pgTable(
  'attendance_mark',
  {
    id: id(),
    schoolId: schoolRef(),
    attendanceDayId: uuid('attendance_day_id').notNull(),
    studentId: uuid('student_id').notNull(),
    status: attendanceStatus('status').notNull(),
    dayPart: dayPart('day_part').notNull().default('full'),
    /** Set when the mark comes from an approved leave request (FR-ATT-07). */
    leaveRequestId: uuid('leave_request_id'),
    note: text('note'),
    ...auditColumns(),
  },
  (t) => [
    uniqueIndex('attendance_mark_day_student_key').on(t.attendanceDayId, t.studentId),
    index('attendance_mark_student_idx').on(t.studentId),
    foreignKey({
      name: 'attendance_mark_day_fk',
      columns: [t.schoolId, t.attendanceDayId],
      foreignColumns: [attendanceDay.schoolId, attendanceDay.id],
    }),
    foreignKey({
      name: 'attendance_mark_student_fk',
      columns: [t.schoolId, t.studentId],
      foreignColumns: [student.schoolId, student.id],
    }),
    ...tenantPolicies(),
  ],
).enableRLS();

/** Corrections after a day was submitted, with who, when and why (FR-ATT-02). */
export const attendanceChange = pgTable(
  'attendance_change',
  {
    id: id(),
    schoolId: schoolRef(),
    kind: text('kind').notNull().default('student'),
    attendanceDayId: uuid('attendance_day_id'),
    staffAttendanceId: uuid('staff_attendance_id'),
    personId: uuid('person_id').notNull(),
    oldStatus: text('old_status').notNull(),
    newStatus: text('new_status').notNull(),
    reason: text('reason').notNull(),
    changedBy: uuid('changed_by').references(() => userAccount.id),
    changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('attendance_change_day_idx').on(t.attendanceDayId),
    index('attendance_change_person_idx').on(t.personId),
    ...tenantPolicies(),
  ],
).enableRLS();
