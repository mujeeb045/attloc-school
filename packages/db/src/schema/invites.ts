import {
  date,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { auditColumns, id, tenantPolicies } from './common.js';
import { school } from './platform.js';
import { guardian } from './students.js';

/*
 * App install invitations (FR-NOT-11, CHG-05): a parent number that has not signed in to the
 * app gets an invitation and at most three reminders, paid by Attloc on every plan. The
 * parent can stop them with the link in the message. A school can hold invitations (for
 * example until the records are checked) and send them later from Settings.
 */
export const inviteStatus = pgEnum('invite_status', [
  /** Not sent yet: the school chose to send later. */
  'held',
  /** Invitation or reminders going out. */
  'inviting',
  /** The parent signed in. */
  'joined',
  /** Invitation and all reminders sent; the parent never signed in. */
  'exhausted',
  /** The parent asked for no more invitations. */
  'opted_out',
]);

export const appInvite = pgTable(
  'app_invite',
  {
    id: id(),
    schoolId: uuid('school_id')
      .notNull()
      .references(() => school.id),
    guardianId: uuid('guardian_id').notNull(),
    status: inviteStatus('status').notNull(),
    sentCount: integer('sent_count').notNull().default(0),
    lastSentAt: timestamp('last_sent_at', { withTimezone: true }),
    /** Day the next invitation or reminder goes (null once nothing more will go). */
    nextOn: date('next_on'),
    /** Secret in the stop link, so a parent can opt out without signing in. */
    stopToken: text('stop_token').notNull(),
    optedOutAt: timestamp('opted_out_at', { withTimezone: true }),
    ...auditColumns(),
  },
  (t) => [
    uniqueIndex('app_invite_guardian_key').on(t.guardianId),
    uniqueIndex('app_invite_stop_token_key').on(t.stopToken),
    index('app_invite_due_idx').on(t.status, t.nextOn),
    foreignKey({
      name: 'app_invite_guardian_fk',
      columns: [t.schoolId, t.guardianId],
      foreignColumns: [guardian.schoolId, guardian.id],
    }),
    ...tenantPolicies(),
  ],
).enableRLS();
