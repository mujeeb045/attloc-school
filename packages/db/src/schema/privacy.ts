import {
  foreignKey,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { auditColumns, id, tenantPolicies } from './common.js';
import { school, userAccount } from './platform.js';
import { guardian, student } from './students.js';

/*
 * Parental consent (CR-01, CR-02, CR-06; privacy design WBS 1.3.4). The school is the data
 * fiduciary; before a parent uses the app or website they read Attloc's privacy notice for
 * the school and agree for each of their children. A new notice version asks again.
 * WhatsApp and SMS are optional purposes a parent can turn off at any time.
 */

/** Platform table: the notice text, one row per version. Attloc publishes; schools read. */
export const privacyNotice = pgTable('privacy_notice', {
  version: text('version').primaryKey(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
});

export const consentPurpose = pgEnum('consent_purpose', ['core_processing', 'whatsapp', 'sms']);
export const consentMethod = pgEnum('consent_method', ['otp', 'in_app']);

export const consentRecord = pgTable(
  'consent_record',
  {
    id: id(),
    schoolId: uuid('school_id')
      .notNull()
      .references(() => school.id),
    guardianId: uuid('guardian_id').notNull(),
    studentId: uuid('student_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => userAccount.id),
    noticeVersion: text('notice_version')
      .notNull()
      .references(() => privacyNotice.version),
    purpose: consentPurpose('purpose').notNull(),
    method: consentMethod('method').notNull(),
    givenAt: timestamp('given_at', { withTimezone: true }).notNull().defaultNow(),
    withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
    ...auditColumns(),
  },
  (t) => [
    uniqueIndex('consent_record_key').on(t.guardianId, t.studentId, t.purpose, t.noticeVersion),
    index('consent_record_school_idx').on(t.schoolId, t.studentId),
    foreignKey({
      name: 'consent_record_guardian_fk',
      columns: [t.schoolId, t.guardianId],
      foreignColumns: [guardian.schoolId, guardian.id],
    }),
    foreignKey({
      name: 'consent_record_student_fk',
      columns: [t.schoolId, t.studentId],
      foreignColumns: [student.schoolId, student.id],
    }),
    ...tenantPolicies(),
  ],
).enableRLS();
