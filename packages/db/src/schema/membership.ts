import { sql } from 'drizzle-orm';
import { boolean, check, pgEnum, pgTable, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { auditColumns, id, tenantPolicies } from './common.js';
import { school, userAccount } from './platform.js';

export const memberRole = pgEnum('member_role', ['admin', 'accountant', 'teacher', 'parent']);
export const membershipStatus = pgEnum('membership_status', ['invited', 'active', 'deactivated']);

/**
 * What a login may do in one school (FR-ACC-03, 05). One person can hold several roles,
 * but at most one of admin or accountant (pre-build review H4).
 */
export const schoolMembership = pgTable(
  'school_membership',
  {
    id: id(),
    schoolId: uuid('school_id')
      .notNull()
      .references(() => school.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => userAccount.id),
    roles: memberRole('roles').array().notNull(),
    canApproveAdmissions: boolean('can_approve_admissions').notNull().default(false),
    status: membershipStatus('status').notNull().default('invited'),
    invitedBy: uuid('invited_by'),
    ...auditColumns(),
  },
  (t) => [
    uniqueIndex('school_membership_school_user_key').on(t.schoolId, t.userId),
    unique('school_membership_school_id_key').on(t.schoolId, t.id),
    check('school_membership_roles_not_empty', sql`cardinality(${t.roles}) > 0`),
    check(
      'school_membership_admin_or_accountant',
      sql`not (${t.roles} @> array['admin','accountant']::member_role[])`,
    ),
    check(
      'school_membership_approver_is_admin',
      sql`not ${t.canApproveAdmissions} or 'admin' = any(${t.roles})`,
    ),
    ...tenantPolicies(),
  ],
);
