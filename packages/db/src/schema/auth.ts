import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { id } from './common.js';
import { userAccount } from './platform.js';

/*
 * Sign-in (WBS 1.4.2, FR-ACC-02, CHG-09). Platform tables: a login is global, so these have
 * no school_id. Only attloc_platform reads them (migration 0005); school requests never do.
 */

export const devicePlatform = pgEnum('device_platform', ['web', 'android']);
export const sessionRevokeReason = pgEnum('session_revoke_reason', [
  'signed_out',
  'signed_out_elsewhere',
  'credential_reset',
  'expired',
  'deactivated',
]);
export const appLock = pgEnum('app_lock', ['off', 'biometric', 'phone_lock']);

/**
 * One signed-in browser or phone. The token itself is never stored, only its SHA-256.
 * Sessions slide: each use pushes expires_at to 90 days later.
 */
export const deviceSession = pgTable(
  'device_session',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => userAccount.id),
    platform: devicePlatform('platform').notNull(),
    deviceId: text('device_id').notNull(),
    deviceName: text('device_name'),
    tokenHash: text('token_hash').notNull(),
    pushToken: text('push_token'),
    appVersion: text('app_version'),
    appLock: appLock('app_lock').notNull().default('off'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedReason: sessionRevokeReason('revoked_reason'),
  },
  (t) => [
    uniqueIndex('device_session_token_key').on(t.tokenHash),
    index('device_session_user_idx').on(t.userId, t.deviceId),
  ],
);

export const otpPurpose = pgEnum('otp_purpose', [
  'first_sign_in',
  'new_device',
  'forgot_pin',
  'signup',
  /** A Super Admin confirming a price or offer change (FR-BIL-07). */
  'confirm_change',
]);

/**
 * A one-time code sent by SMS. 6 digits, 5 minutes, 5 tries. code_hash is an HMAC with the
 * server secret, so a copy of the database alone cannot recover codes.
 * After a first sign-in or a forgotten PIN, the verified challenge carries a short-lived
 * credential token for setting the new PIN.
 */
export const otpChallenge = pgTable(
  'otp_challenge',
  {
    id: id(),
    mobile: text('mobile').notNull(),
    userId: uuid('user_id').references(() => userAccount.id),
    purpose: otpPurpose('purpose').notNull(),
    deviceId: text('device_id').notNull(),
    codeHash: text('code_hash').notNull(),
    attempts: integer('attempts').notNull().default(0),
    ip: text('ip'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    credentialTokenHash: text('credential_token_hash'),
    credentialTokenExpiresAt: timestamp('credential_token_expires_at', { withTimezone: true }),
    usedAt: timestamp('used_at', { withTimezone: true }),
    /** For a school registration: the form, kept until the code is checked. */
    payload: jsonb('payload'),
  },
  (t) => [
    index('otp_challenge_mobile_idx').on(t.mobile, t.createdAt),
    index('otp_challenge_ip_idx').on(t.ip, t.createdAt),
    uniqueIndex('otp_challenge_credential_token_key')
      .on(t.credentialTokenHash)
      .where(sql`${t.credentialTokenHash} is not null`),
  ],
);

/**
 * Each sign-in code sent by SMS as the backup to WhatsApp (Firebase phone sign-in, chosen
 * 27 Dec 2026). Google charges for every SMS sent, resends too, so every send is a row and
 * the whole platform has a daily limit (SMS_BACKUP_DAILY_LIMIT).
 */
export const smsBackupSend = pgTable(
  'sms_backup_send',
  {
    id: id(),
    challengeId: uuid('challenge_id')
      .notNull()
      .references(() => otpChallenge.id),
    mobile: text('mobile').notNull(),
    ip: text('ip'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('sms_backup_send_created_idx').on(t.createdAt),
    index('sms_backup_send_mobile_idx').on(t.mobile, t.createdAt),
  ],
);
