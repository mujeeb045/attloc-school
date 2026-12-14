import { sql } from 'drizzle-orm';
import { pgPolicy, pgRole, timestamp, uuid } from 'drizzle-orm/pg-core';
import { newId } from '@attloc/shared';

/**
 * Database roles (created in migration 0000, never by drizzle-kit):
 * - attloc_app: the API's role for school requests. Row-level security limits it to the
 *   school set with `app.school_id` for the current transaction.
 * - attloc_platform: Super Admin screens and background jobs that work across schools.
 * Neither role owns the tables, so neither can change the schema, and neither has DELETE.
 */
export const appRole = pgRole('attloc_app').existing();
export const platformRole = pgRole('attloc_platform').existing();

/** The school chosen for this transaction, or NULL when none is set. */
export const currentSchoolId = sql`nullif(current_setting('app.school_id', true), '')::uuid`;

export const id = () =>
  uuid('id')
    .primaryKey()
    .$defaultFn(() => newId());

export const auditColumns = () => ({
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  createdBy: uuid('created_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  updatedBy: uuid('updated_by'),
});

/**
 * The two policies every school-owned table carries (data model §12, risk R19).
 * A table that has a school_id column but not these policies fails the RLS coverage test.
 */
export function tenantPolicies() {
  return [
    pgPolicy('tenant_isolation', {
      as: 'permissive',
      for: 'all',
      to: appRole,
      using: sql`school_id = ${currentSchoolId}`,
      withCheck: sql`school_id = ${currentSchoolId}`,
    }),
    pgPolicy('platform_access', {
      as: 'permissive',
      for: 'all',
      to: platformRole,
      using: sql`true`,
      withCheck: sql`true`,
    }),
  ];
}
