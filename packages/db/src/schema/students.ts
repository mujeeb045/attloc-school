import { sql } from 'drizzle-orm';
import {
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
import { auditColumns, id, tenantPolicies } from './common.js';
import { school, userAccount } from './platform.js';
import { academicYear, schoolClass, section } from './setup.js';

/*
 * Students, parents and enrolments (WBS 1.4.3, data model §4 and §6, CHG-17).
 * Who the child is lives on student; where they sit in a year lives on enrolment, so the
 * class history is never lost. Sensitive identity and health data sit apart in
 * student_sensitive, encrypted in the app with a separate key.
 */

const schoolRef = () =>
  uuid('school_id')
    .notNull()
    .references(() => school.id);

export const gender = pgEnum('gender', ['male', 'female', 'other']);
export const studentStatus = pgEnum('student_status', ['active', 'transferred', 'left']);

export const student = pgTable(
  'student',
  {
    id: id(),
    schoolId: schoolRef(),
    admissionNo: text('admission_no').notNull(),
    formNo: text('form_no'),
    firstName: text('first_name').notNull(),
    lastName: text('last_name'),
    dob: date('dob'),
    gender: gender('gender'),
    address: text('address'),
    placeOfBirth: text('place_of_birth'),
    birthState: text('birth_state'),
    nationality: text('nationality'),
    motherTongue: text('mother_tongue'),
    idMark1: text('id_mark_1'),
    idMark2: text('id_mark_2'),
    studentMobile: text('student_mobile'),
    enquiryChildId: uuid('enquiry_child_id'),
    admittedOn: date('admitted_on'),
    status: studentStatus('status').notNull().default('active'),
    leftOn: date('left_on'),
    leftReason: text('left_reason'),
    photoFileId: uuid('photo_file_id'),
    /** Personal details erased on request (FR-DAT-04); fee records stay, without the name. */
    erasedAt: timestamp('erased_at', { withTimezone: true }),
    ...auditColumns(),
  },
  (t) => [
    unique('student_school_id_key').on(t.schoolId, t.id),
    uniqueIndex('student_school_admission_no_key').on(t.schoolId, t.admissionNo),
    // Partial and misspelt name search (FR-STU-04).
    index('student_name_trgm_idx').using(
      'gin',
      sql`(lower(${t.firstName} || ' ' || coalesce(${t.lastName}, ''))) gin_trgm_ops`,
    ),
    ...tenantPolicies(),
  ],
);

/**
 * Optional sensitive fields, kept apart so fewer screens and roles read them (CR-04, CHG-17).
 * Aadhaar and health notes are encrypted by the API (AES-256-GCM) before they reach here.
 */
export const studentSensitive = pgTable(
  'student_sensitive',
  {
    id: id(),
    schoolId: schoolRef(),
    studentId: uuid('student_id').notNull(),
    aadhaarEncrypted: text('aadhaar_encrypted'),
    aadhaarLast4: text('aadhaar_last4'),
    apaarId: text('apaar_id'),
    pen: text('pen'),
    bloodGroup: text('blood_group'),
    religion: text('religion'),
    category: text('category'),
    previousSchool: text('previous_school'),
    previousSchoolLocation: text('previous_school_location'),
    previousClass: text('previous_class'),
    previousYear: text('previous_year'),
    previousResult: text('previous_result'),
    healthEncrypted: text('health_encrypted'),
    hasHealthNotes: boolean('has_health_notes').notNull().default(false),
    healthUpdatedBy: uuid('health_updated_by'),
    healthUpdatedAt: timestamp('health_updated_at', { withTimezone: true }),
    ...auditColumns(),
  },
  (t) => [
    uniqueIndex('student_sensitive_student_key').on(t.studentId),
    foreignKey({
      name: 'student_sensitive_student_fk',
      columns: [t.schoolId, t.studentId],
      foreignColumns: [student.schoolId, student.id],
    }),
    ...tenantPolicies(),
  ],
);

export const enrolmentStatus = pgEnum('enrolment_status', [
  'joining',
  'active',
  'promoted',
  'moved',
  'left',
]);

/** Where a student sits in one academic year. Drives fee dues and attendance lists. */
export const enrolment = pgTable(
  'enrolment',
  {
    id: id(),
    schoolId: schoolRef(),
    studentId: uuid('student_id').notNull(),
    academicYearId: uuid('academic_year_id').notNull(),
    classId: uuid('class_id').notNull(),
    sectionId: uuid('section_id'),
    rollNo: integer('roll_no'),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date'),
    status: enrolmentStatus('status').notNull().default('active'),
    ...auditColumns(),
  },
  (t) => [
    uniqueIndex('enrolment_one_open_per_year')
      .on(t.studentId, t.academicYearId)
      .where(sql`${t.status} in ('joining', 'active')`),
    index('enrolment_section_idx').on(t.schoolId, t.sectionId),
    foreignKey({
      name: 'enrolment_student_fk',
      columns: [t.schoolId, t.studentId],
      foreignColumns: [student.schoolId, student.id],
    }),
    foreignKey({
      name: 'enrolment_year_fk',
      columns: [t.schoolId, t.academicYearId],
      foreignColumns: [academicYear.schoolId, academicYear.id],
    }),
    foreignKey({
      name: 'enrolment_class_fk',
      columns: [t.schoolId, t.classId],
      foreignColumns: [schoolClass.schoolId, schoolClass.id],
    }),
    foreignKey({
      name: 'enrolment_section_fk',
      columns: [t.schoolId, t.sectionId],
      foreignColumns: [section.schoolId, section.id],
    }),
    ...tenantPolicies(),
  ],
);

export const guardianRelation = pgEnum('guardian_relation', ['father', 'mother', 'guardian']);

/**
 * A parent or guardian, one row per mobile per school, so siblings share a parent and one
 * login shows every child (FR-ACC-06). user_id is the login, set when the record is made.
 */
export const guardian = pgTable(
  'guardian',
  {
    id: id(),
    schoolId: schoolRef(),
    userId: uuid('user_id').references(() => userAccount.id),
    name: text('name').notNull(),
    mobile: text('mobile').notNull(),
    email: text('email'),
    qualification: text('qualification'),
    occupation: text('occupation'),
    aadhaarEncrypted: text('aadhaar_encrypted'),
    aadhaarLast4: text('aadhaar_last4'),
    erasedAt: timestamp('erased_at', { withTimezone: true }),
    ...auditColumns(),
  },
  (t) => [
    unique('guardian_school_id_key').on(t.schoolId, t.id),
    uniqueIndex('guardian_school_mobile_key').on(t.schoolId, t.mobile),
    ...tenantPolicies(),
  ],
);

export const studentGuardian = pgTable(
  'student_guardian',
  {
    id: id(),
    schoolId: schoolRef(),
    studentId: uuid('student_id').notNull(),
    guardianId: uuid('guardian_id').notNull(),
    relation: guardianRelation('relation').notNull(),
    isPrimary: boolean('is_primary').notNull().default(false),
    receivesMessages: boolean('receives_messages').notNull().default(true),
    ...auditColumns(),
  },
  (t) => [
    uniqueIndex('student_guardian_key').on(t.studentId, t.guardianId),
    uniqueIndex('student_guardian_one_primary')
      .on(t.studentId)
      .where(sql`${t.isPrimary}`),
    index('student_guardian_guardian_idx').on(t.schoolId, t.guardianId),
    foreignKey({
      name: 'student_guardian_student_fk',
      columns: [t.schoolId, t.studentId],
      foreignColumns: [student.schoolId, student.id],
    }),
    foreignKey({
      name: 'student_guardian_guardian_fk',
      columns: [t.schoolId, t.guardianId],
      foreignColumns: [guardian.schoolId, guardian.id],
    }),
    ...tenantPolicies(),
  ],
);
