import { sql } from 'drizzle-orm';
import {
  date,
  foreignKey,
  pgEnum,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { auditColumns, id, tenantPolicies } from './common.js';
import { schoolMembership } from './membership.js';
import { school, userAccount } from './platform.js';

export const staffStatus = pgEnum('staff_status', ['active', 'deactivated']);

/**
 * Everyone on the school's staff list (FR-ACC-05, CHG-06), including drivers and ayahs who
 * never sign in (record-only: no membership). Attendance and leave will hang off this row.
 * What a person may do lives on their membership's roles, so it is never stored twice.
 */
export const staffMember = pgTable(
  'staff_member',
  {
    id: id(),
    schoolId: uuid('school_id')
      .notNull()
      .references(() => school.id),
    userId: uuid('user_id').references(() => userAccount.id),
    membershipId: uuid('membership_id'),
    name: text('name').notNull(),
    mobile: text('mobile'),
    jobTitle: text('job_title'),
    dateOfJoining: date('date_of_joining'),
    status: staffStatus('status').notNull().default('active'),
    ...auditColumns(),
  },
  (t) => [
    unique('staff_member_school_id_key').on(t.schoolId, t.id),
    uniqueIndex('staff_member_active_mobile_key')
      .on(t.schoolId, t.mobile)
      .where(sql`${t.status} = 'active' and ${t.mobile} is not null`),
    uniqueIndex('staff_member_membership_key')
      .on(t.membershipId)
      .where(sql`${t.membershipId} is not null`),
    foreignKey({
      name: 'staff_member_membership_fk',
      columns: [t.schoolId, t.membershipId],
      foreignColumns: [schoolMembership.schoolId, schoolMembership.id],
    }),
    ...tenantPolicies(),
  ],
);
