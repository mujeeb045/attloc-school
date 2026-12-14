import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  foreignKey,
  integer,
  pgEnum,
  pgTable,
  text,
  time,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { auditColumns, id, tenantPolicies } from './common.js';
import { schoolMembership } from './membership.js';
import { school } from './platform.js';

/*
 * School setup (WBS 1.4.1, FR-SET-01 to 05, data model §5).
 * Child rows point at their parents through (school_id, parent_id) so a row can never
 * reference another school's year, class or section, even if the app passes a wrong id.
 */

export const saturdayRule = pgEnum('saturday_rule', [
  'all_working',
  'all_off',
  '2nd_4th_off',
  '1st_3rd_off',
]);
export const academicYearStatus = pgEnum('academic_year_status', ['planned', 'current', 'closed']);
export const recordStatus = pgEnum('record_status', ['active', 'archived']);
export const holidayAudience = pgEnum('holiday_audience', ['everyone', 'students', 'staff']);

const schoolRef = () =>
  uuid('school_id')
    .notNull()
    .references(() => school.id);

export const academicYear = pgTable(
  'academic_year',
  {
    id: id(),
    schoolId: schoolRef(),
    label: text('label').notNull(),
    startsOn: date('starts_on').notNull(),
    endsOn: date('ends_on').notNull(),
    saturdayRule: saturdayRule('saturday_rule').notNull().default('all_working'),
    schoolStartTime: time('school_start_time'),
    staffStartTime: time('staff_start_time'),
    lateAfterMinutes: integer('late_after_minutes').notNull().default(10),
    isCurrent: boolean('is_current').notNull().default(false),
    status: academicYearStatus('status').notNull().default('planned'),
    ...auditColumns(),
  },
  (t) => [
    unique('academic_year_school_id_key').on(t.schoolId, t.id),
    uniqueIndex('academic_year_school_label_key').on(t.schoolId, t.label),
    uniqueIndex('academic_year_one_current_per_school')
      .on(t.schoolId)
      .where(sql`${t.isCurrent}`),
    check('academic_year_dates', sql`${t.endsOn} > ${t.startsOn}`),
    check('academic_year_late_minutes', sql`${t.lateAfterMinutes} >= 0`),
    ...tenantPolicies(),
  ],
);

/** Classes (Nursery to 12, any name allowed) last for years. */
export const schoolClass = pgTable(
  'class',
  {
    id: id(),
    schoolId: schoolRef(),
    name: text('name').notNull(),
    sortOrder: integer('sort_order').notNull(),
    status: recordStatus('status').notNull().default('active'),
    ...auditColumns(),
  },
  (t) => [
    unique('class_school_id_key').on(t.schoolId, t.id),
    uniqueIndex('class_school_name_key').on(t.schoolId, t.name),
    ...tenantPolicies(),
  ],
);

/** Sections belong to one academic year; year roll-over copies them forward. */
export const section = pgTable(
  'section',
  {
    id: id(),
    schoolId: schoolRef(),
    academicYearId: uuid('academic_year_id').notNull(),
    classId: uuid('class_id').notNull(),
    name: text('name').notNull(),
    classTeacherMembershipId: uuid('class_teacher_membership_id'),
    capacity: integer('capacity'),
    ...auditColumns(),
  },
  (t) => [
    unique('section_school_id_key').on(t.schoolId, t.id),
    uniqueIndex('section_year_class_name_key').on(t.academicYearId, t.classId, t.name),
    foreignKey({
      name: 'section_academic_year_fk',
      columns: [t.schoolId, t.academicYearId],
      foreignColumns: [academicYear.schoolId, academicYear.id],
    }),
    foreignKey({
      name: 'section_class_fk',
      columns: [t.schoolId, t.classId],
      foreignColumns: [schoolClass.schoolId, schoolClass.id],
    }),
    foreignKey({
      name: 'section_class_teacher_fk',
      columns: [t.schoolId, t.classTeacherMembershipId],
      foreignColumns: [schoolMembership.schoolId, schoolMembership.id],
    }),
    check('section_capacity', sql`${t.capacity} is null or ${t.capacity} > 0`),
    ...tenantPolicies(),
  ],
);

export const subject = pgTable(
  'subject',
  {
    id: id(),
    schoolId: schoolRef(),
    name: text('name').notNull(),
    code: text('code'),
    status: recordStatus('status').notNull().default('active'),
    ...auditColumns(),
  },
  (t) => [
    unique('subject_school_id_key').on(t.schoolId, t.id),
    uniqueIndex('subject_school_name_key').on(t.schoolId, t.name),
    ...tenantPolicies(),
  ],
);

/** Subject teachers per section (FR-SET-04). A sprint 1 timetable will build on these rows. */
export const sectionSubject = pgTable(
  'section_subject',
  {
    id: id(),
    schoolId: schoolRef(),
    sectionId: uuid('section_id').notNull(),
    subjectId: uuid('subject_id').notNull(),
    teacherMembershipId: uuid('teacher_membership_id'),
    ...auditColumns(),
  },
  (t) => [
    uniqueIndex('section_subject_key').on(t.sectionId, t.subjectId),
    foreignKey({
      name: 'section_subject_section_fk',
      columns: [t.schoolId, t.sectionId],
      foreignColumns: [section.schoolId, section.id],
    }),
    foreignKey({
      name: 'section_subject_subject_fk',
      columns: [t.schoolId, t.subjectId],
      foreignColumns: [subject.schoolId, subject.id],
    }),
    foreignKey({
      name: 'section_subject_teacher_fk',
      columns: [t.schoolId, t.teacherMembershipId],
      foreignColumns: [schoolMembership.schoolId, schoolMembership.id],
    }),
    ...tenantPolicies(),
  ],
);

/** Holidays tagged for students, staff or everyone (FR-SET-05, CHG-10). */
export const holiday = pgTable(
  'holiday',
  {
    id: id(),
    schoolId: schoolRef(),
    academicYearId: uuid('academic_year_id').notNull(),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date').notNull(),
    name: text('name').notNull(),
    audience: holidayAudience('audience').notNull().default('everyone'),
    /** Empty means every class. */
    classIds: uuid('class_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    notifyOnAdd: boolean('notify_on_add').notNull().default(true),
    remindDayBefore: boolean('remind_day_before').notNull().default(true),
    /** Set when the holiday notice is posted (notices arrive with WBS 1.4.6). */
    noticeId: uuid('notice_id'),
    ...auditColumns(),
  },
  (t) => [
    foreignKey({
      name: 'holiday_academic_year_fk',
      columns: [t.schoolId, t.academicYearId],
      foreignColumns: [academicYear.schoolId, academicYear.id],
    }),
    check('holiday_dates', sql`${t.toDate} >= ${t.fromDate}`),
    ...tenantPolicies(),
  ],
);
