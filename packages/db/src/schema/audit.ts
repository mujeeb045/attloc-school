import { sql } from 'drizzle-orm';
import {
  index,
  jsonb,
  pgEnum,
  pgPolicy,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { appRole, currentSchoolId, id, platformRole } from './common.js';
import { school } from './platform.js';

export const auditAction = pgEnum('audit_action', [
  'login',
  'failed_login',
  'lockout',
  'pin_change',
  'view_health',
  'view_document',
  'reveal_aadhaar',
  'create',
  'update',
  'cancel',
  'approve',
  'reject',
  'correct',
  'export',
  'support_access',
  'price_change',
  'delete_request',
  // Personal data removed by a retention job (e.g. old enquiries, FR-STU-10).
  'purge',
]);

/**
 * Who did what (FR-ACC-08). Append-only: migration 0002 removes UPDATE from both runtime roles.
 * school_id is empty for platform events such as a failed login before a school is chosen.
 */
export const auditLog = pgTable(
  'audit_log',
  {
    id: id(),
    schoolId: uuid('school_id').references(() => school.id),
    actorUserId: uuid('actor_user_id'),
    action: auditAction('action').notNull(),
    entity: text('entity'),
    entityId: uuid('entity_id'),
    changes: jsonb('changes'),
    ip: text('ip'),
    userAgent: text('user_agent'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('audit_log_school_at_idx').on(t.schoolId, t.at),
    pgPolicy('tenant_isolation', {
      for: 'all',
      to: appRole,
      using: sql`school_id = ${currentSchoolId}`,
      withCheck: sql`school_id = ${currentSchoolId}`,
    }),
    pgPolicy('platform_access', {
      for: 'all',
      to: platformRole,
      using: sql`true`,
      withCheck: sql`true`,
    }),
  ],
);
