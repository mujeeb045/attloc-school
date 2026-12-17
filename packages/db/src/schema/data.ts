import {
  boolean,
  date,
  index,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { auditColumns, id, tenantPolicies } from './common.js';
import { school, userAccount } from './platform.js';

/*
 * The school's own data (FR-DAT-01, 02, 04; CR-02). An Admin can download everything as one
 * Excel file at any time (each download is logged here and in the audit log); parents ask
 * the school to show, correct or erase their child's data; and a school can ask Attloc to
 * delete its account, which it may cancel for 7 days.
 */

/** One full school export (FR-DAT-01). The file is made on request and not kept. */
export const exportJob = pgTable(
  'export_job',
  {
    id: id(),
    schoolId: uuid('school_id')
      .notNull()
      .references(() => school.id),
    requestedBy: uuid('requested_by')
      .notNull()
      .references(() => userAccount.id),
    scope: text('scope').notNull().default('all'),
    includeHealth: boolean('include_health').notNull().default(false),
    includeSensitiveIds: boolean('include_sensitive_ids').notNull().default(false),
    /** Rows written per sheet, so the log says what left the system. */
    rowCounts: jsonb('row_counts').$type<Record<string, number>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('export_job_school_idx').on(t.schoolId, t.createdAt), ...tenantPolicies()],
).enableRLS();

export const dataRequestKind = pgEnum('data_request_kind', [
  /** A copy of what the school holds about the child. */
  'access',
  'correction',
  'erasure',
  /** The school asks Attloc to delete the school's account and data (FR-DAT-02). */
  'school_deletion',
]);
export const dataRequestStatus = pgEnum('data_request_status', [
  'open',
  'done',
  'declined',
  'cancelled',
]);

export const dataRequest = pgTable(
  'data_request',
  {
    id: id(),
    schoolId: uuid('school_id')
      .notNull()
      .references(() => school.id),
    kind: dataRequestKind('kind').notNull(),
    /** The login that asked: a parent, or the Admin who recorded it or asked to delete. */
    requestedBy: uuid('requested_by')
      .notNull()
      .references(() => userAccount.id),
    /** Who it is about; empty for a school deletion. */
    subjectStudentId: uuid('subject_student_id'),
    guardianId: uuid('guardian_id'),
    /** "parent" (asked in the app or website) or "office" (asked on paper or by phone). */
    channel: text('channel').notNull().default('parent'),
    details: text('details'),
    status: dataRequestStatus('status').notNull().default('open'),
    /** The school answers by this day. For a deletion: the last day it can be cancelled. */
    dueOn: date('due_on').notNull(),
    response: text('response'),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    completedBy: uuid('completed_by'),
    /** Rows changed when the data was erased. */
    erasedCounts: jsonb('erased_counts').$type<Record<string, number>>(),
    ...auditColumns(),
  },
  (t) => [
    index('data_request_school_idx').on(t.schoolId, t.status, t.dueOn),
    index('data_request_student_idx').on(t.schoolId, t.subjectStudentId),
    ...tenantPolicies(),
  ],
).enableRLS();

/** Days the school has to answer a parent's request (Claude's choice; DPDP rules allow up to 90). */
export const DATA_REQUEST_DAYS = 30;
/** Days a school can cancel its own deletion request and download its data (29 Nov decision). */
export const DELETION_CANCEL_DAYS = 7;

export type DataRequestKind = (typeof dataRequestKind.enumValues)[number];
