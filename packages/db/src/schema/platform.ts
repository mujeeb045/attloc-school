import { sql } from 'drizzle-orm';
import {
  integer,
  pgEnum,
  pgPolicy,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { appRole, auditColumns, currentSchoolId, id, platformRole } from './common.js';

export const schoolBoard = pgEnum('school_board', [
  'cbse',
  'icse',
  'state',
  'ib',
  'cambridge',
  'nios',
  'other',
]);
export const schoolStatus = pgEnum('school_status', [
  'active',
  'suspended',
  'deletion_requested',
  'deleted',
]);
export const classLabel = pgEnum('class_label', ['class', 'std', 'grade']);

/** The tenant. A platform table: it has no school_id, its own id is the tenant key. */
export const school = pgTable(
  'school',
  {
    id: id(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    board: schoolBoard('board').notNull(),
    boardName: text('board_name'),
    affiliationNo: text('affiliation_no'),
    udiseCode: text('udise_code'),
    gstin: text('gstin'),
    address: text('address'),
    city: text('city'),
    state: text('state'),
    pincode: text('pincode'),
    phone: text('phone'),
    email: text('email'),
    logoFileId: uuid('logo_file_id'),
    classLabel: classLabel('class_label').notNull().default('class'),
    /** Staff leave balances run from the 1st of this month (default April). */
    leaveYearStartMonth: smallint('leave_year_start_month').notNull().default(4),
    status: schoolStatus('status').notNull().default('active'),
    suspendedReason: text('suspended_reason'),
    ...auditColumns(),
  },
  (t) => [
    uniqueIndex('school_slug_key').on(t.slug),
    // A school request can read and edit only its own school row; only the platform creates schools.
    pgPolicy('tenant_own_school', {
      for: 'select',
      to: appRole,
      using: sql`id = ${currentSchoolId}`,
    }),
    pgPolicy('tenant_update_own_school', {
      for: 'update',
      to: appRole,
      using: sql`id = ${currentSchoolId}`,
      withCheck: sql`id = ${currentSchoolId}`,
    }),
    pgPolicy('platform_access', {
      for: 'all',
      to: platformRole,
      using: sql`true`,
      withCheck: sql`true`,
    }),
  ],
);

export const credentialKind = pgEnum('credential_kind', ['pin', 'password']);
export const userStatus = pgEnum('user_status', ['active', 'disabled']);

/**
 * A login. Global and keyed by mobile, because one parent can have children in two schools
 * (data model §4). Sign-in itself is WBS 1.4.2; this is the shape it builds on.
 */
export const userAccount = pgTable(
  'user_account',
  {
    id: id(),
    mobile: text('mobile').notNull(),
    email: text('email'),
    credentialKind: credentialKind('credential_kind'),
    credentialHash: text('credential_hash'),
    credentialSetAt: timestamp('credential_set_at', { withTimezone: true }),
    failedAttempts: integer('failed_attempts').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    displayName: text('display_name'),
    status: userStatus('status').notNull().default('active'),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    ...auditColumns(),
  },
  (t) => [
    uniqueIndex('user_account_mobile_key').on(t.mobile),
    uniqueIndex('user_account_email_key').on(t.email),
  ],
);

export const platformAdminRole = pgEnum('platform_admin_role', ['owner', 'support']);

/** Super Admin access across schools (FR-ACC-07). */
export const platformAdmin = pgTable(
  'platform_admin',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => userAccount.id),
    role: platformAdminRole('role').notNull(),
    ...auditColumns(),
  },
  (t) => [uniqueIndex('platform_admin_user_key').on(t.userId)],
);
