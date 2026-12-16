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

/*
 * Notices and messages (WBS 1.4.6, FR-NOT-01 to 10). A notice is written once; a message
 * row is made for each person it reaches (siblings' parents once), which is both their
 * inbox and the delivery report. Push and the in-app inbox carry everything (CHG-03);
 * WhatsApp, SMS and email come later on Pro with credits (CHG-05).
 */

const schoolRef = () =>
  uuid('school_id')
    .notNull()
    .references(() => school.id);

export const noticeAudience = pgEnum('notice_audience', [
  'school',
  'classes',
  'sections',
  'students',
  'all_staff',
  'teachers',
]);
export const postedAs = pgEnum('posted_as', ['admin', 'teacher']);

export const notice = pgTable(
  'notice',
  {
    id: id(),
    schoolId: schoolRef(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    audience: noticeAudience('audience').notNull(),
    audienceIds: uuid('audience_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    attachmentFileId: uuid('attachment_file_id'),
    postedBy: uuid('posted_by').references(() => userAccount.id),
    postedAs: postedAs('posted_as').notNull(),
    publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
    expiresOn: date('expires_on'),
    recipientCount: integer('recipient_count').notNull().default(0),
    ...auditColumns(),
  },
  (t) => [
    unique('notice_school_id_key').on(t.schoolId, t.id),
    index('notice_published_idx').on(t.schoolId, t.publishedAt),
    ...tenantPolicies(),
  ],
).enableRLS();

export const noticeRead = pgTable(
  'notice_read',
  {
    id: id(),
    schoolId: schoolRef(),
    noticeId: uuid('notice_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => userAccount.id),
    readAt: timestamp('read_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('notice_read_key').on(t.noticeId, t.userId),
    foreignKey({
      name: 'notice_read_notice_fk',
      columns: [t.schoolId, t.noticeId],
      foreignColumns: [notice.schoolId, notice.id],
    }),
    ...tenantPolicies(),
  ],
).enableRLS();

export const messageChannel = pgEnum('message_channel', ['push', 'sms', 'whatsapp', 'email']);
export const messagePurpose = pgEnum('message_purpose', [
  'notice',
  'staff_notice',
  'alert',
  'fee_reminder',
  'receipt',
  'urgent',
  'app_invite',
]);
export const messageStatus = pgEnum('message_status', [
  'queued',
  'sent',
  'delivered',
  'failed',
  'no_app',
  /** Not sent: the parent turned this channel off, or the school had no credits left. */
  'skipped',
]);

/** One message to one person on one channel: their inbox row and the delivery report. */
export const message = pgTable(
  'message',
  {
    id: id(),
    schoolId: schoolRef(),
    noticeId: uuid('notice_id'),
    userId: uuid('user_id').references(() => userAccount.id),
    studentId: uuid('student_id'),
    guardianId: uuid('guardian_id'),
    channel: messageChannel('channel').notNull().default('push'),
    purpose: messagePurpose('purpose').notNull(),
    paidBy: text('paid_by').notNull().default('school'),
    isUrgent: boolean('is_urgent').notNull().default(false),
    studentDueId: uuid('student_due_id'),
    title: text('title').notNull(),
    body: text('body').notNull(),
    link: text('link'),
    credits: integer('credits').notNull().default(0),
    /** A WhatsApp or SMS copy of a push message the app did not deliver (CHG-03 fallback). */
    fallbackOf: uuid('fallback_of'),
    status: messageStatus('status').notNull().default('queued'),
    provider: text('provider'),
    providerMessageId: text('provider_message_id'),
    error: text('error'),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('message_user_idx').on(t.userId, t.createdAt),
    index('message_notice_idx').on(t.noticeId),
    index('message_queue_idx').on(t.status, t.createdAt),
    uniqueIndex('message_fallback_key')
      .on(t.fallbackOf)
      .where(sql`${t.fallbackOf} is not null`),
    foreignKey({
      name: 'message_notice_fk',
      columns: [t.schoolId, t.noticeId],
      foreignColumns: [notice.schoolId, notice.id],
    }),
    ...tenantPolicies(),
  ],
).enableRLS();

export const paidRecipients = pgEnum('paid_recipients', ['all_selected', 'main_contact_only']);

/** Per-school message settings (Settings > Messages and alerts). */
export const notificationSetting = pgTable(
  'notification_setting',
  {
    schoolId: schoolRef().primaryKey(),
    absenceAlertOn: boolean('absence_alert_on').notNull().default(true),
    absenceEscalateWhatsapp: boolean('absence_escalate_whatsapp').notNull().default(false),
    feeRemindersOn: boolean('fee_reminders_on').notNull().default(true),
    paidRecipients: paidRecipients('paid_recipients').notNull().default('all_selected'),
    whatsappReceiptsOn: boolean('whatsapp_receipts_on').notNull().default(false),
    appInvitesOn: boolean('app_invites_on').notNull().default(true),
    inviteOnAddStudent: boolean('invite_on_add_student').notNull().default(true),
    ...auditColumns(),
  },
  () => [...tenantPolicies()],
).enableRLS();

/** When fee reminders go (FR-NOT-04): one rule per school, set by an Admin. */
export const feeReminderRule = pgTable(
  'fee_reminder_rule',
  {
    schoolId: schoolRef().primaryKey(),
    daysBefore: integer('days_before').notNull().default(3),
    onDueDate: boolean('on_due_date').notNull().default(true),
    firstDaysAfter: integer('first_days_after').notNull().default(7),
    repeatEveryDays: integer('repeat_every_days').notNull().default(15),
    repeatMax: integer('repeat_max').notNull().default(3),
    ...auditColumns(),
  },
  () => [...tenantPolicies()],
).enableRLS();

/*
 * Parent concerns (FR-NOT-12, CHG-16): a parent raises a concern about their child; it goes
 * to the class teacher and escalates to the Admins if nobody replies in time. Push only.
 */
export const concernCategory = pgEnum('concern_category', [
  'academics',
  'behaviour',
  'bullying',
  'health',
  'transport',
  'fees',
  'facilities',
  'other',
]);
export const concernStatus = pgEnum('concern_status', [
  'open',
  'in_progress',
  'resolved',
  'closed',
]);

export const concern = pgTable(
  'concern',
  {
    id: id(),
    schoolId: schoolRef(),
    studentId: uuid('student_id').notNull(),
    raisedByUserId: uuid('raised_by_user_id')
      .notNull()
      .references(() => userAccount.id),
    category: concernCategory('category').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull(),
    photoFileId: uuid('photo_file_id'),
    status: concernStatus('status').notNull().default('open'),
    assignedToMembershipId: uuid('assigned_to_membership_id'),
    replyDueAt: timestamp('reply_due_at', { withTimezone: true }).notNull(),
    firstReplyAt: timestamp('first_reply_at', { withTimezone: true }),
    escalatedAt: timestamp('escalated_at', { withTimezone: true }),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    reopenedCount: integer('reopened_count').notNull().default(0),
    ...auditColumns(),
  },
  (t) => [
    unique('concern_school_id_key').on(t.schoolId, t.id),
    index('concern_status_idx').on(t.schoolId, t.status),
    index('concern_student_idx').on(t.studentId),
    ...tenantPolicies(),
  ],
).enableRLS();

export const concernAuthorRole = pgEnum('concern_author_role', [
  'parent',
  'teacher',
  'admin',
  'system',
]);

export const concernMessage = pgTable(
  'concern_message',
  {
    id: id(),
    schoolId: schoolRef(),
    concernId: uuid('concern_id').notNull(),
    authorUserId: uuid('author_user_id').references(() => userAccount.id),
    authorRole: concernAuthorRole('author_role').notNull(),
    body: text('body').notNull(),
    isInternalNote: boolean('is_internal_note').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('concern_message_concern_idx').on(t.concernId, t.createdAt),
    foreignKey({
      name: 'concern_message_concern_fk',
      columns: [t.schoolId, t.concernId],
      foreignColumns: [concern.schoolId, concern.id],
    }),
    ...tenantPolicies(),
  ],
).enableRLS();

export const concernSetting = pgTable(
  'concern_setting',
  {
    schoolId: schoolRef().primaryKey(),
    enabled: boolean('enabled').notNull().default(true),
    escalateAfterHours: integer('escalate_after_hours').notNull().default(48),
    closeAfterResolvedDays: integer('close_after_resolved_days').notNull().default(7),
    ...auditColumns(),
  },
  () => [...tenantPolicies()],
).enableRLS();
