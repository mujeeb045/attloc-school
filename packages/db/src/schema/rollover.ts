import { sql } from 'drizzle-orm';
import {
  date,
  foreignKey,
  jsonb,
  pgEnum,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { auditColumns, id, tenantPolicies } from './common.js';
import { school, userAccount } from './platform.js';
import { academicYear } from './setup.js';

/*
 * Moving a school to its next academic year (data model §3, FR-SET-06): who goes to which
 * class, who repeats, who leaves. Saved as a plan, confirmed by an Admin, run on the new
 * year's first day (or at once if that day has come), and undoable for 7 days.
 */

const schoolRef = () =>
  uuid('school_id')
    .notNull()
    .references(() => school.id);

export const rolloverStatus = pgEnum('rollover_status', [
  'draft',
  'scheduled',
  'started',
  'undone',
]);

export interface RolloverPlan {
  /** Each class of the old year: the class it moves to next year, or null when it leaves. */
  classMap: Record<string, string | null>;
  /** Students who stay in the same class. */
  repeat: string[];
  /** Students who leave at the end of the year, whatever their class. */
  leave: string[];
}

export interface RolloverResult {
  /** Enrolments made by the rollover, removed again on undo. */
  createdEnrolmentIds: string[];
  /** Old-year enrolments closed as promoted or left. */
  closedEnrolmentIds: string[];
  /** Joining students who became active. */
  activatedEnrolmentIds: string[];
  /** Students marked as left (final class or chosen to leave). */
  leftStudentIds: string[];
  /** Fee dues created for the new year, cancelled again on undo (WBS 1.4.4). */
  createdDueIds?: string[];
}

export const yearRollover = pgTable(
  'year_rollover',
  {
    id: id(),
    schoolId: schoolRef(),
    fromYearId: uuid('from_year_id').notNull(),
    toYearId: uuid('to_year_id').notNull(),
    status: rolloverStatus('status').notNull().default('draft'),
    plan: jsonb('plan').$type<RolloverPlan>().notNull(),
    result: jsonb('result').$type<RolloverResult>(),
    confirmedBy: uuid('confirmed_by').references(() => userAccount.id),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    startsOn: date('starts_on').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    undoUntil: timestamp('undo_until', { withTimezone: true }),
    ...auditColumns(),
  },
  (t) => [
    // One live plan per pair of years; an undone one may be planned again.
    uniqueIndex('year_rollover_one_live')
      .on(t.schoolId, t.fromYearId)
      .where(sql`${t.status} <> 'undone'`),
    foreignKey({
      name: 'year_rollover_from_fk',
      columns: [t.schoolId, t.fromYearId],
      foreignColumns: [academicYear.schoolId, academicYear.id],
    }),
    foreignKey({
      name: 'year_rollover_to_fk',
      columns: [t.schoolId, t.toYearId],
      foreignColumns: [academicYear.schoolId, academicYear.id],
    }),
    ...tenantPolicies(),
  ],
);
