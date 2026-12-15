import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  foreignKey,
  index,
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
import { gender, guardianRelation, student } from './students.js';

/*
 * Admission enquiries (FR-STU-08, CHG-18): the office records an enquiry, a principal (an
 * Admin who may approve admissions) decides, then the office admits from it in one step.
 * Not admitted enquiries are removed 12 months after their last change (delete_after).
 */

const schoolRef = () =>
  uuid('school_id')
    .notNull()
    .references(() => school.id);

export const enquiryStatus = pgEnum('enquiry_status', [
  'new',
  'with_principal',
  'more_info',
  'approved',
  'admitted',
  'not_joining',
]);

export const heardFrom = pgEnum('heard_from', [
  'friend',
  'sibling',
  'website',
  'social_media',
  'banner',
  'walk_in',
  'phone',
  'other',
]);

export const enquiry = pgTable(
  'enquiry',
  {
    id: id(),
    schoolId: schoolRef(),
    enquiryNo: text('enquiry_no').notNull(),
    academicYearId: uuid('academic_year_id').notNull(),
    parentName: text('parent_name').notNull(),
    relation: guardianRelation('relation').notNull(),
    mobile: text('mobile').notNull(),
    altMobile: text('alt_mobile'),
    email: text('email'),
    area: text('area'),
    siblingInSchool: boolean('sibling_in_school').notNull().default(false),
    siblingStudentId: uuid('sibling_student_id'),
    transportNeeded: boolean('transport_needed').notNull().default(false),
    heardFrom: heardFrom('heard_from'),
    followUpOn: date('follow_up_on'),
    notes: text('notes'),
    status: enquiryStatus('status').notNull().default('new'),
    decidedBy: uuid('decided_by').references(() => userAccount.id),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionNote: text('decision_note'),
    consentAt: timestamp('consent_at', { withTimezone: true }).notNull(),
    deleteAfter: date('delete_after'),
    ...auditColumns(),
  },
  (t) => [
    unique('enquiry_school_id_key').on(t.schoolId, t.id),
    uniqueIndex('enquiry_school_no_key').on(t.schoolId, t.enquiryNo),
    index('enquiry_status_idx').on(t.schoolId, t.status),
    foreignKey({
      name: 'enquiry_year_fk',
      columns: [t.schoolId, t.academicYearId],
      foreignColumns: [academicYear.schoolId, academicYear.id],
    }),
    foreignKey({
      name: 'enquiry_sibling_fk',
      columns: [t.schoolId, t.siblingStudentId],
      foreignColumns: [student.schoolId, student.id],
    }),
    ...tenantPolicies(),
  ],
);

export const enquiryChild = pgTable(
  'enquiry_child',
  {
    id: id(),
    schoolId: schoolRef(),
    enquiryId: uuid('enquiry_id').notNull(),
    name: text('name').notNull(),
    dob: date('dob'),
    gender: gender('gender'),
    classId: uuid('class_id').notNull(),
    currentSchool: text('current_school'),
    studentId: uuid('student_id'),
    ...auditColumns(),
  },
  (t) => [
    unique('enquiry_child_school_id_key').on(t.schoolId, t.id),
    uniqueIndex('enquiry_child_student_key')
      .on(t.studentId)
      .where(sql`${t.studentId} is not null`),
    foreignKey({
      name: 'enquiry_child_enquiry_fk',
      columns: [t.schoolId, t.enquiryId],
      foreignColumns: [enquiry.schoolId, enquiry.id],
    }),
    foreignKey({
      name: 'enquiry_child_class_fk',
      columns: [t.schoolId, t.classId],
      foreignColumns: [schoolClass.schoolId, schoolClass.id],
    }),
    foreignKey({
      name: 'enquiry_child_student_fk',
      columns: [t.schoolId, t.studentId],
      foreignColumns: [student.schoolId, student.id],
    }),
    ...tenantPolicies(),
  ],
);

export const enquiryAction = pgEnum('enquiry_action', [
  'created',
  'sent',
  'approved',
  'more_info',
  'not_joining',
  'note',
  'admitted',
]);

/** The history shown on an enquiry. */
export const enquiryEvent = pgTable(
  'enquiry_event',
  {
    id: id(),
    schoolId: schoolRef(),
    enquiryId: uuid('enquiry_id').notNull(),
    actorUserId: uuid('actor_user_id').notNull(),
    action: enquiryAction('action').notNull(),
    note: text('note'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('enquiry_event_enquiry_idx').on(t.enquiryId),
    foreignKey({
      name: 'enquiry_event_enquiry_fk',
      columns: [t.schoolId, t.enquiryId],
      foreignColumns: [enquiry.schoolId, enquiry.id],
    }),
    ...tenantPolicies(),
  ],
);
