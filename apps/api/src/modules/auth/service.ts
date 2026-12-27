import {
  and,
  auditLog,
  deviceSession,
  eq,
  gt,
  inArray,
  isNull,
  ne,
  otpChallenge,
  platformAdmin,
  school,
  schoolMembership,
  smsBackupSend,
  sql,
  schoolSubscription,
  staffMember,
  startTrial,
  userAccount,
  type Db,
  type SQL,
} from '@attloc/db';
import { newId } from '@attloc/shared';
import { AppError } from '../../errors.js';
import { todayIst } from '../fees/util.js';
import type { PhoneTokenVerifier } from './firebase.js';
import type { OtpSender } from './otp-sender.js';
import {
  checkCredential,
  hashCredential,
  newOtp,
  newToken,
  otpHash,
  sameHash,
  sha256,
  verifyCredential,
  type CredentialKind,
} from './secrets.js';

export const SESSION_DAYS = 90;
export const OTP_MINUTES = 5;
export const OTP_MAX_TRIES = 5;
export const LOCK_AFTER_FAILURES = 5;
export const LOCK_MINUTES = 15;
const CREDENTIAL_TOKEN_MINUTES = 10;
const OTP_RESEND_SECONDS = 30;
const OTP_PER_MOBILE_PER_HOUR = 5;
const OTP_PER_IP_PER_HOUR = 30;
/** Cost guard against SMS pumping: new-school sign-ups text unknown numbers. */
export const SIGNUP_OTP_PER_HOUR = 100;

const DAY_MS = 86_400_000;
const SMS_BACKUP_WAIT_SECONDS = 20;
const SMS_BACKUP_PER_CHALLENGE = 2;
const SMS_BACKUP_PER_MOBILE_PER_DAY = 3;
const SMS_BACKUP_PER_IP_PER_DAY = 10;

export interface SmsBackupOptions {
  /** Checks Firebase phone sign-in tokens; without one the SMS backup is off. */
  verifier?: PhoneTokenVerifier | undefined;
  /** Most backup SMS a day across the whole platform (SMS_BACKUP_DAILY_LIMIT). */
  dailyLimit?: number;
  /** Called when someone is turned away because the daily limit is reached. */
  onDailyLimit?: (limit: number) => void;
}

/** Midnight in India (IST, UTC+5:30) at the start of the day containing `now`. */
function istDayStart(now: Date): Date {
  const offset = 330 * MIN_MS;
  const ist = now.getTime() + offset;
  return new Date(ist - (ist % DAY_MS) - offset);
}
const MIN_MS = 60_000;

export interface Device {
  deviceId: string;
  platform: 'web' | 'android';
  deviceName?: string | undefined;
  appVersion?: string | undefined;
}

export interface Caller {
  ip: string;
  userAgent?: string | undefined;
}

export type StartResult =
  | { next: 'pin' | 'password' }
  | { next: 'otp'; challengeId: string; expiresInSeconds: number; via: 'whatsapp' | 'sms' };

export interface RegistrationForm {
  schoolName: string;
  board: 'cbse' | 'icse' | 'state' | 'ib' | 'cambridge' | 'nios' | 'other';
  boardName?: string | undefined;
  city: string;
  state: string;
  adminName: string;
  mobile: string;
  email?: string | undefined;
}

export interface SessionResult {
  token: string;
  expiresAt: Date;
  userId: string;
}

const wrongCode = () =>
  new AppError(400, 'wrong_code', 'That code is wrong or has expired. Ask for a new one.');
const wrongSecret = () => new AppError(401, 'wrong_credentials', 'Wrong mobile number or PIN.');

/**
 * Sign-in rules (FR-ACC-02, CHG-09, security design §5):
 * OTP only at first sign-in, on a new phone or for a forgotten PIN; otherwise PIN or password.
 * Runs as attloc_platform because a login belongs to no single school.
 */
export class AuthService {
  constructor(
    private readonly db: Db,
    private readonly otp: OtpSender,
    private readonly secret: string,
    private readonly now: () => Date = () => new Date(),
    private readonly backup: SmsBackupOptions = {},
  ) {}

  /** First step: which proof do we need from this number on this device? */
  async start(mobile: string, device: Device, caller: Caller): Promise<StartResult> {
    const user = await this.findUser(mobile);
    if (user?.status === 'disabled') {
      throw new AppError(
        403,
        'disabled',
        'This number cannot sign in. Please contact your school.',
      );
    }
    if (user?.credentialHash && (await this.isKnownDevice(user.id, device.deviceId))) {
      return { next: user.credentialKind ?? 'pin' };
    }
    const purpose = user?.credentialHash ? 'new_device' : 'first_sign_in';
    return this.sendOtp(mobile, user?.id ?? null, purpose, device.deviceId, caller);
  }

  /** "Forgot PIN": always by OTP, and a new PIN signs every other device out. */
  async forgot(mobile: string, device: Device, caller: Caller): Promise<StartResult> {
    const user = await this.findUser(mobile);
    if (user?.status === 'disabled') {
      throw new AppError(
        403,
        'disabled',
        'This number cannot sign in. Please contact your school.',
      );
    }
    return this.sendOtp(mobile, user?.id ?? null, 'forgot_pin', device.deviceId, caller);
  }

  /**
   * Register a new school (FR-ACC-01). The mobile is checked by OTP before anything is
   * created; the form waits on the challenge until then.
   */
  async register(form: RegistrationForm, device: Device, caller: Caller): Promise<StartResult> {
    const user = await this.findUser(form.mobile);
    if (user?.status === 'disabled') {
      throw new AppError(
        403,
        'disabled',
        'This number cannot sign in. Please contact Attloc support.',
      );
    }
    return this.sendOtp(form.mobile, user?.id ?? null, 'signup', device.deviceId, caller, form);
  }

  /**
   * Check the code. A new phone with a PIN already set is signed in straight away; a first
   * sign-in or forgotten PIN gets a short-lived token to set the PIN with.
   */
  async verifyOtp(
    challengeId: string,
    code: string,
    device: Device,
    caller: Caller,
  ): Promise<{ session: SessionResult } | { credentialToken: string }> {
    const now = this.now();
    const [ch] = await this.db.select().from(otpChallenge).where(eq(otpChallenge.id, challengeId));
    if (
      !ch ||
      ch.verifiedAt ||
      ch.usedAt ||
      ch.expiresAt <= now ||
      ch.deviceId !== device.deviceId
    ) {
      throw wrongCode();
    }
    if (ch.attempts >= OTP_MAX_TRIES) throw wrongCode();
    await this.db
      .update(otpChallenge)
      .set({ attempts: sql`${otpChallenge.attempts} + 1` })
      .where(eq(otpChallenge.id, ch.id));
    // A challenge for an unknown number has no user and can never succeed.
    const known = ch.userId !== null || ch.purpose === 'signup';
    if (!known || !sameHash(ch.codeHash, otpHash(this.secret, ch.id, code))) {
      throw wrongCode();
    }
    return this.finishVerified(ch, device, caller);
  }

  /** What happens once the number is proven, by the WhatsApp code or the backup SMS. */
  private async finishVerified(
    ch: typeof otpChallenge.$inferSelect,
    device: Device,
    caller: Caller,
  ): Promise<{ session: SessionResult } | { credentialToken: string }> {
    const now = this.now();
    if (ch.purpose === 'signup') {
      return this.completeRegistration(ch, device, caller);
    }
    // Change confirmations are checked by confirmChange, never here.
    if (ch.purpose === 'confirm_change') throw wrongCode();
    const userId = ch.userId!;

    if (ch.purpose === 'new_device') {
      await this.db
        .update(otpChallenge)
        .set({ verifiedAt: now, usedAt: now })
        .where(eq(otpChallenge.id, ch.id));
      const session = await this.createSession(userId, device, caller);
      return { session };
    }
    const credentialToken = newToken();
    await this.db
      .update(otpChallenge)
      .set({
        verifiedAt: now,
        credentialTokenHash: sha256(credentialToken),
        credentialTokenExpiresAt: new Date(now.getTime() + CREDENTIAL_TOKEN_MINUTES * MIN_MS),
      })
      .where(eq(otpChallenge.id, ch.id));
    return { credentialToken };
  }

  /**
   * "Didn't get it on WhatsApp? Send by SMS": allow one Firebase SMS for an open sign-in
   * challenge. Google charges for every SMS, so there are limits per challenge, number and IP,
   * and one daily limit for the whole platform. Unknown numbers are treated the same as known
   * ones (they count, but can never sign in), so the answer reveals nothing.
   */
  async smsBackupStart(
    challengeId: string,
    device: Device,
    caller: Caller,
  ): Promise<{ phoneNumber: string }> {
    if (!this.backup.verifier) {
      throw new AppError(
        409,
        'sms_unavailable',
        'Codes by SMS are not available. Please use WhatsApp.',
      );
    }
    const now = this.now();
    const [ch] = await this.db.select().from(otpChallenge).where(eq(otpChallenge.id, challengeId));
    if (
      !ch ||
      ch.verifiedAt ||
      ch.usedAt ||
      ch.expiresAt <= now ||
      ch.deviceId !== device.deviceId ||
      ch.purpose === 'confirm_change'
    ) {
      throw wrongCode();
    }
    if (now.getTime() - ch.createdAt.getTime() < SMS_BACKUP_WAIT_SECONDS * 1000) {
      throw new AppError(
        429,
        'too_soon',
        'Please give WhatsApp half a minute. If the code still has not come, try SMS.',
      );
    }
    const dayStart = istDayStart(now);
    const count = async (where: SQL | undefined) =>
      (
        (await this.db
          .select({ n: sql<number>`count(*)::int` })
          .from(smsBackupSend)
          .where(where)) as [{ n: number }]
      )[0].n;
    const [forChallenge, forMobile, forIp] = await Promise.all([
      count(eq(smsBackupSend.challengeId, ch.id)),
      count(and(eq(smsBackupSend.mobile, ch.mobile), gt(smsBackupSend.createdAt, dayStart))),
      count(and(eq(smsBackupSend.ip, caller.ip), gt(smsBackupSend.createdAt, dayStart))),
    ]);
    if (
      forChallenge >= SMS_BACKUP_PER_CHALLENGE ||
      forMobile >= SMS_BACKUP_PER_MOBILE_PER_DAY ||
      forIp >= SMS_BACKUP_PER_IP_PER_DAY
    ) {
      throw new AppError(429, 'too_many', 'Too many SMS codes today. Please use WhatsApp.');
    }
    const limit = this.backup.dailyLimit ?? 30;
    // One transaction with a lock, so two people at the limit can't both get through.
    const ok = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('sms_backup_send'))`);
      const [{ n }] = (await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(smsBackupSend)
        .where(gt(smsBackupSend.createdAt, dayStart))) as [{ n: number }];
      if (n >= limit) return false;
      await tx.insert(smsBackupSend).values({
        id: newId(),
        challengeId: ch.id,
        mobile: ch.mobile,
        ip: caller.ip,
        createdAt: now,
      });
      // The SMS may take a minute: give the person time to type it.
      await tx
        .update(otpChallenge)
        .set({ expiresAt: new Date(now.getTime() + OTP_MINUTES * 2 * MIN_MS) })
        .where(eq(otpChallenge.id, ch.id));
      return true;
    });
    if (!ok) {
      this.backup.onDailyLimit?.(limit);
      throw new AppError(
        429,
        'sms_busy',
        'Codes by SMS are used up for today. Please use WhatsApp, or try SMS again tomorrow.',
      );
    }
    return { phoneNumber: `+91${ch.mobile.replace(/^91(?=\d{10}$)/, '')}` };
  }

  /** Finish a sign-in with the Firebase token from the backup SMS instead of a code. */
  async verifyBySms(
    challengeId: string,
    idToken: string,
    device: Device,
    caller: Caller,
  ): Promise<{ session: SessionResult } | { credentialToken: string }> {
    const verifier = this.backup.verifier;
    if (!verifier) throw wrongCode();
    const now = this.now();
    const [ch] = await this.db.select().from(otpChallenge).where(eq(otpChallenge.id, challengeId));
    if (
      !ch ||
      ch.verifiedAt ||
      ch.usedAt ||
      ch.expiresAt <= now ||
      ch.deviceId !== device.deviceId ||
      ch.purpose === 'confirm_change' ||
      ch.attempts >= OTP_MAX_TRIES
    ) {
      throw wrongCode();
    }
    await this.db
      .update(otpChallenge)
      .set({ attempts: sql`${otpChallenge.attempts} + 1` })
      .where(eq(otpChallenge.id, ch.id));
    const [sent] = await this.db
      .select({ id: smsBackupSend.id })
      .from(smsBackupSend)
      .where(eq(smsBackupSend.challengeId, ch.id))
      .limit(1);
    const phone = sent ? await verifier.verify(idToken) : null;
    const known = ch.userId !== null || ch.purpose === 'signup';
    if (!known || !phone || phone !== `+91${ch.mobile.replace(/^91(?=\d{10}$)/, '')}`) {
      throw wrongCode();
    }
    return this.finishVerified(ch, device, caller);
  }

  /** Backup SMS sent today and the daily limit, for the Super Admin overview. */
  async smsBackupToday(): Promise<{ sent: number; limit: number; on: boolean }> {
    const [{ n }] = (await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(smsBackupSend)
      .where(gt(smsBackupSend.createdAt, istDayStart(this.now())))) as [{ n: number }];
    return { sent: n, limit: this.backup.dailyLimit ?? 30, on: Boolean(this.backup.verifier) };
  }

  /** Send a signed-in person a code to confirm a sensitive change (Super Admin prices). */
  async startConfirm(userId: string, sessionId: string, caller: Caller): Promise<StartResult> {
    const [user] = await this.db.select().from(userAccount).where(eq(userAccount.id, userId));
    if (!user) throw new AppError(401, 'not_signed_in', 'Please sign in.');
    return this.sendOtp(user.mobile, user.id, 'confirm_change', `confirm:${sessionId}`, caller);
  }

  /** Check and use up a confirmation code from startConfirm. Returns when it was confirmed. */
  async confirmChange(
    userId: string,
    sessionId: string,
    challengeId: string,
    code: string,
  ): Promise<Date> {
    const now = this.now();
    const [ch] = await this.db.select().from(otpChallenge).where(eq(otpChallenge.id, challengeId));
    if (
      !ch ||
      ch.purpose !== 'confirm_change' ||
      ch.userId !== userId ||
      ch.deviceId !== `confirm:${sessionId}` ||
      ch.usedAt ||
      ch.expiresAt <= now ||
      ch.attempts >= OTP_MAX_TRIES
    ) {
      throw wrongCode();
    }
    await this.db
      .update(otpChallenge)
      .set({ attempts: sql`${otpChallenge.attempts} + 1` })
      .where(eq(otpChallenge.id, ch.id));
    if (!sameHash(ch.codeHash, otpHash(this.secret, ch.id, code))) throw wrongCode();
    await this.db
      .update(otpChallenge)
      .set({ verifiedAt: now, usedAt: now })
      .where(eq(otpChallenge.id, ch.id));
    return now;
  }

  /** Set the PIN or password after a verified OTP, then sign in. */
  async setCredential(
    credentialToken: string,
    kind: CredentialKind,
    secret: string,
    device: Device,
    caller: Caller,
  ): Promise<SessionResult> {
    checkCredential(kind, secret);
    const now = this.now();
    const [ch] = await this.db
      .select()
      .from(otpChallenge)
      .where(eq(otpChallenge.credentialTokenHash, sha256(credentialToken)));
    if (
      !ch?.userId ||
      ch.usedAt ||
      !ch.credentialTokenExpiresAt ||
      ch.credentialTokenExpiresAt <= now ||
      ch.deviceId !== device.deviceId
    ) {
      throw new AppError(400, 'expired', 'This step has expired. Please start again.');
    }
    const userId = ch.userId;
    const hashed = await hashCredential(secret);

    await this.db.transaction(async (tx) => {
      await tx.update(otpChallenge).set({ usedAt: now }).where(eq(otpChallenge.id, ch.id));
      await tx
        .update(userAccount)
        .set({
          credentialKind: kind,
          credentialHash: hashed,
          credentialSetAt: now,
          failedAttempts: 0,
          lockedUntil: null,
          updatedBy: userId,
        })
        .where(eq(userAccount.id, userId));
      if (ch.purpose === 'forgot_pin') {
        await this.revokeAll(tx as unknown as Db, userId, 'credential_reset');
      }
      await tx.insert(auditLog).values({
        actorUserId: userId,
        action: 'pin_change',
        entity: 'user_account',
        entityId: userId,
        changes: { kind, reason: ch.purpose },
        ip: caller.ip,
        userAgent: caller.userAgent ?? null,
      });
    });
    return this.createSession(userId, device, caller);
  }

  /** PIN or password sign-in on a device that has signed in before. */
  async signIn(
    mobile: string,
    secret: string,
    device: Device,
    caller: Caller,
  ): Promise<SessionResult> {
    const now = this.now();
    const user = await this.findUser(mobile);
    if (!user?.credentialHash || user.status === 'disabled') {
      // Spend similar time as a real check so the answer does not reveal which numbers exist.
      await verifyCredential(DUMMY_HASH, secret);
      throw wrongSecret();
    }
    if (user.lockedUntil && user.lockedUntil > now) {
      throw lockedError(user.lockedUntil, now);
    }
    if (!(await this.isKnownDevice(user.id, device.deviceId))) {
      throw new AppError(401, 'new_device', 'This is a new device. Sign in with an OTP first.');
    }

    await this.checkSecret(user, secret, caller);
    return this.createSession(user.id, device, caller);
  }

  /**
   * Re-confirm the signed-in person with their PIN or password, e.g. before an online payment
   * on a phone with no screen lock (CHG-14). Same tries and lockout as sign-in.
   */
  async confirmCredential(userId: string, secret: string, caller: Caller): Promise<void> {
    const [user] = await this.db.select().from(userAccount).where(eq(userAccount.id, userId));
    if (!user?.credentialHash) throw wrongSecret();
    const now = this.now();
    if (user.lockedUntil && user.lockedUntil > now) throw lockedError(user.lockedUntil, now);
    try {
      await this.checkSecret(user, secret, caller);
    } catch (err) {
      if (err instanceof AppError && err.code === 'wrong_credentials') {
        throw new AppError(401, 'wrong_credentials', 'That PIN or password is wrong.');
      }
      throw err;
    }
  }

  private async checkSecret(
    user: typeof userAccount.$inferSelect,
    secret: string,
    caller: Caller,
  ): Promise<void> {
    const now = this.now();
    if (!(await verifyCredential(user.credentialHash!, secret))) {
      const failures = user.failedAttempts + 1;
      const lock = failures >= LOCK_AFTER_FAILURES;
      const lockedUntil = lock ? new Date(now.getTime() + LOCK_MINUTES * MIN_MS) : null;
      await this.db
        .update(userAccount)
        .set({ failedAttempts: lock ? 0 : failures, lockedUntil })
        .where(eq(userAccount.id, user.id));
      await this.db.insert(auditLog).values({
        actorUserId: user.id,
        action: lock ? 'lockout' : 'failed_login',
        entity: 'user_account',
        entityId: user.id,
        ip: caller.ip,
        userAgent: caller.userAgent ?? null,
      });
      if (lockedUntil) throw lockedError(lockedUntil, now);
      throw wrongSecret();
    }

    await this.db
      .update(userAccount)
      .set({ failedAttempts: 0, lockedUntil: null })
      .where(eq(userAccount.id, user.id));
  }

  /** Change PIN or password while signed in; other devices are signed out. */
  async changeCredential(
    userId: string,
    sessionId: string,
    current: string,
    kind: CredentialKind,
    secret: string,
    caller: Caller,
  ): Promise<void> {
    checkCredential(kind, secret);
    const [user] = await this.db.select().from(userAccount).where(eq(userAccount.id, userId));
    if (!user?.credentialHash || !(await verifyCredential(user.credentialHash, current))) {
      throw new AppError(401, 'wrong_credentials', 'Your current PIN or password is wrong.');
    }
    await this.db
      .update(userAccount)
      .set({
        credentialKind: kind,
        credentialHash: await hashCredential(secret),
        credentialSetAt: this.now(),
      })
      .where(eq(userAccount.id, userId));
    await this.revokeAll(this.db, userId, 'credential_reset', sessionId);
    await this.db.insert(auditLog).values({
      actorUserId: userId,
      action: 'pin_change',
      entity: 'user_account',
      entityId: userId,
      changes: { kind, reason: 'changed' },
      ip: caller.ip,
      userAgent: caller.userAgent ?? null,
    });
  }

  /** Look up a session token. Slides the 90-day expiry at most once an hour. */
  async resolveSession(token: string): Promise<{ sessionId: string; userId: string } | null> {
    const now = this.now();
    const [row] = await this.db
      .select({
        id: deviceSession.id,
        userId: deviceSession.userId,
        lastSeenAt: deviceSession.lastSeenAt,
        status: userAccount.status,
      })
      .from(deviceSession)
      .innerJoin(userAccount, eq(userAccount.id, deviceSession.userId))
      .where(
        and(
          eq(deviceSession.tokenHash, sha256(token)),
          isNull(deviceSession.revokedAt),
          gt(deviceSession.expiresAt, now),
        ),
      );
    if (!row || row.status !== 'active') return null;
    if (now.getTime() - row.lastSeenAt.getTime() > 60 * MIN_MS) {
      await this.db
        .update(deviceSession)
        .set({ lastSeenAt: now, expiresAt: new Date(now.getTime() + SESSION_DAYS * DAY_MS) })
        .where(eq(deviceSession.id, row.id));
    }
    return { sessionId: row.id, userId: row.userId };
  }

  async signOut(sessionId: string): Promise<void> {
    await this.db
      .update(deviceSession)
      .set({ revokedAt: this.now(), revokedReason: 'signed_out' })
      .where(and(eq(deviceSession.id, sessionId), isNull(deviceSession.revokedAt)));
  }

  /** The phone's push token (Firebase), saved on its session. One session per token. */
  async setPushToken(sessionId: string, token: string | null): Promise<void> {
    await this.db.transaction(async (tx) => {
      if (token) {
        await tx
          .update(deviceSession)
          .set({ pushToken: null })
          .where(and(eq(deviceSession.pushToken, token), ne(deviceSession.id, sessionId)));
      }
      await tx
        .update(deviceSession)
        .set({ pushToken: token })
        .where(eq(deviceSession.id, sessionId));
    });
  }

  /** "Sign out other devices" (parent and staff settings). */
  async signOutOthers(userId: string, keepSessionId: string): Promise<number> {
    return this.revokeAll(this.db, userId, 'signed_out_elsewhere', keepSessionId);
  }

  /** The schools and roles this login can use, for the school switcher. */
  async memberships(userId: string) {
    return this.db
      .select({
        membershipId: schoolMembership.id,
        schoolId: school.id,
        schoolName: school.name,
        roles: schoolMembership.roles,
        schoolStatus: school.status,
      })
      .from(schoolMembership)
      .innerJoin(school, eq(school.id, schoolMembership.schoolId))
      .where(
        and(
          eq(schoolMembership.userId, userId),
          eq(schoolMembership.status, 'active'),
          // A school that asked to be deleted keeps working for its 7 days to cancel (FR-DAT-02).
          inArray(school.status, ['active', 'deletion_requested']),
        ),
      )
      .orderBy(school.name);
  }

  async profile(userId: string) {
    const [u] = await this.db
      .select({
        id: userAccount.id,
        mobile: userAccount.mobile,
        displayName: userAccount.displayName,
        credentialKind: userAccount.credentialKind,
      })
      .from(userAccount)
      .where(eq(userAccount.id, userId));
    return u;
  }

  /** 'owner' or 'support' for Attloc's own Super Admins, otherwise null (FR-ACC-07). */
  async platformRole(userId: string): Promise<'owner' | 'support' | null> {
    const [a] = await this.db
      .select({ role: platformAdmin.role })
      .from(platformAdmin)
      .where(eq(platformAdmin.userId, userId));
    return a?.role ?? null;
  }

  // ---------------------------------------------------------------------------------------

  private async findUser(mobile: string) {
    const [u] = await this.db.select().from(userAccount).where(eq(userAccount.mobile, mobile));
    return u;
  }

  /** A device is known if this login signed in on it before and was not forced out since. */
  private async isKnownDevice(userId: string, deviceId: string): Promise<boolean> {
    const rows = await this.db
      .select({ reason: deviceSession.revokedReason })
      .from(deviceSession)
      .where(and(eq(deviceSession.userId, userId), eq(deviceSession.deviceId, deviceId)))
      .orderBy(sql`${deviceSession.createdAt} desc`)
      .limit(1);
    const reason = rows[0]?.reason;
    return rows.length > 0 && (reason === null || reason === 'signed_out' || reason === 'expired');
  }

  private async sendOtp(
    mobile: string,
    userId: string | null,
    purpose: 'first_sign_in' | 'new_device' | 'forgot_pin' | 'signup' | 'confirm_change',
    deviceId: string,
    caller: Caller,
    payload?: RegistrationForm,
  ): Promise<StartResult> {
    const now = this.now();
    const hourAgo = new Date(now.getTime() - 60 * MIN_MS);
    const recent = await this.db
      .select({ createdAt: otpChallenge.createdAt })
      .from(otpChallenge)
      .where(and(eq(otpChallenge.mobile, mobile), gt(otpChallenge.createdAt, hourAgo)))
      .orderBy(sql`${otpChallenge.createdAt} desc`);
    const latest = recent[0]?.createdAt;
    if (latest && now.getTime() - latest.getTime() < OTP_RESEND_SECONDS * 1000) {
      throw new AppError(429, 'too_soon', 'Please wait 30 seconds before asking for another code.');
    }
    const [{ count: ipCount }] = (await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(otpChallenge)
      .where(and(eq(otpChallenge.ip, caller.ip), gt(otpChallenge.createdAt, hourAgo)))) as [
      { count: number },
    ];
    if (recent.length >= OTP_PER_MOBILE_PER_HOUR || ipCount >= OTP_PER_IP_PER_HOUR) {
      throw new AppError(429, 'too_many', 'Too many codes asked for. Please try again in an hour.');
    }
    if (purpose === 'signup' && !userId) {
      const [{ count: signups }] = (await this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(otpChallenge)
        .where(
          and(
            eq(otpChallenge.purpose, 'signup'),
            isNull(otpChallenge.userId),
            gt(otpChallenge.createdAt, hourAgo),
          ),
        )) as [{ count: number }];
      if (signups >= SIGNUP_OTP_PER_HOUR) {
        throw new AppError(
          429,
          'busy',
          'Too many schools are signing up right now. Please try again in an hour.',
        );
      }
    }

    const code = newOtp();
    const expiresAt = new Date(now.getTime() + OTP_MINUTES * MIN_MS);
    const id = newId();
    await this.db.insert(otpChallenge).values({
      id,
      mobile,
      userId,
      purpose,
      deviceId,
      codeHash: otpHash(this.secret, id, code),
      ip: caller.ip,
      createdAt: now,
      expiresAt,
      payload: payload ?? null,
    });
    // Unknown numbers get the same answer but no SMS: the reply does not reveal who is
    // registered, and we pay for no messages to strangers.
    if (userId || purpose === 'signup') await this.otp.send(mobile, code);
    return { next: 'otp', challengeId: id, expiresInSeconds: OTP_MINUTES * 60, via: this.otp.via };
  }

  private async completeRegistration(
    ch: typeof otpChallenge.$inferSelect,
    device: Device,
    caller: Caller,
  ): Promise<{ session: SessionResult } | { credentialToken: string }> {
    const form = ch.payload as RegistrationForm;
    const now = this.now();
    const credentialToken = newToken();
    const { userId, hasCredential } = await this.db.transaction(async (tx) => {
      let [user] = await tx.select().from(userAccount).where(eq(userAccount.mobile, ch.mobile));
      if (!user) {
        [user] = await tx
          .insert(userAccount)
          .values({ mobile: ch.mobile, displayName: form.adminName, email: form.email ?? null })
          .returning();
      }
      const [created] = await tx
        .insert(school)
        .values({
          name: form.schoolName,
          slug: `${slugify(form.schoolName)}-${newId().slice(-6)}`,
          board: form.board,
          boardName: form.boardName ?? null,
          city: form.city,
          state: form.state,
          email: form.email ?? null,
          phone: ch.mobile,
          createdBy: user!.id,
          updatedBy: user!.id,
        })
        .returning({ id: school.id });
      const [membership] = await tx
        .insert(schoolMembership)
        .values({
          schoolId: created!.id,
          userId: user!.id,
          roles: ['admin'],
          canApproveAdmissions: true,
          status: 'active',
          createdBy: user!.id,
          updatedBy: user!.id,
        })
        .returning({ id: schoolMembership.id });
      await tx.insert(staffMember).values({
        schoolId: created!.id,
        userId: user!.id,
        membershipId: membership!.id,
        name: form.adminName,
        mobile: ch.mobile,
        createdBy: user!.id,
        updatedBy: user!.id,
      });
      // 14 days of Pro to try (FR-BIL-04): one trial per mobile, across all its schools.
      const [hadTrial] = await tx
        .select({ id: schoolSubscription.id })
        .from(schoolSubscription)
        .innerJoin(school, eq(school.id, schoolSubscription.schoolId))
        .where(and(eq(school.createdBy, user!.id), eq(schoolSubscription.source, 'trial')))
        .limit(1);
      if (!hadTrial) await startTrial(tx, created!.id, todayIst(now), user!.id);
      await tx.insert(auditLog).values({
        schoolId: created!.id,
        actorUserId: user!.id,
        action: 'create',
        entity: 'school',
        entityId: created!.id,
        changes: { registered: form.schoolName, termsAcceptedAt: now.toISOString() },
        ip: caller.ip,
        userAgent: caller.userAgent ?? null,
      });
      const hasCredential = Boolean(user!.credentialHash);
      await tx
        .update(otpChallenge)
        .set({
          userId: user!.id,
          verifiedAt: now,
          ...(hasCredential
            ? { usedAt: now }
            : {
                credentialTokenHash: sha256(credentialToken),
                credentialTokenExpiresAt: new Date(
                  now.getTime() + CREDENTIAL_TOKEN_MINUTES * MIN_MS,
                ),
              }),
        })
        .where(eq(otpChallenge.id, ch.id));
      return { userId: user!.id, hasCredential };
    });
    if (hasCredential) return { session: await this.createSession(userId, device, caller) };
    return { credentialToken };
  }

  private async createSession(
    userId: string,
    device: Device,
    caller: Caller,
  ): Promise<SessionResult> {
    const now = this.now();
    const token = newToken();
    const expiresAt = new Date(now.getTime() + SESSION_DAYS * DAY_MS);
    await this.db.transaction(async (tx) => {
      // One live session per device: signing in again replaces the old one.
      await tx
        .update(deviceSession)
        .set({ revokedAt: now, revokedReason: 'signed_out' })
        .where(
          and(
            eq(deviceSession.userId, userId),
            eq(deviceSession.deviceId, device.deviceId),
            isNull(deviceSession.revokedAt),
          ),
        );
      await tx.insert(deviceSession).values({
        userId,
        platform: device.platform,
        deviceId: device.deviceId,
        deviceName: device.deviceName ?? null,
        appVersion: device.appVersion ?? null,
        tokenHash: sha256(token),
        createdAt: now,
        lastSeenAt: now,
        expiresAt,
      });
      await tx.update(userAccount).set({ lastLoginAt: now }).where(eq(userAccount.id, userId));
      // An invited staff member or parent becomes active at their first sign-in.
      await tx
        .update(schoolMembership)
        .set({ status: 'active' })
        .where(and(eq(schoolMembership.userId, userId), eq(schoolMembership.status, 'invited')));
      await tx.insert(auditLog).values({
        actorUserId: userId,
        action: 'login',
        entity: 'device_session',
        changes: { platform: device.platform },
        ip: caller.ip,
        userAgent: caller.userAgent ?? null,
      });
    });
    return { token, expiresAt, userId };
  }

  private async revokeAll(
    db: Db,
    userId: string,
    reason: 'signed_out_elsewhere' | 'credential_reset',
    keepSessionId?: string,
  ): Promise<number> {
    const live = await db
      .select({ id: deviceSession.id })
      .from(deviceSession)
      .where(and(eq(deviceSession.userId, userId), isNull(deviceSession.revokedAt)));
    const ids = live.map((s) => s.id).filter((id) => id !== keepSessionId);
    if (ids.length === 0) return 0;
    await db
      .update(deviceSession)
      .set({ revokedAt: this.now(), revokedReason: reason })
      .where(inArray(deviceSession.id, ids));
    return ids.length;
  }
}

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'school'
  );
}

function lockedError(until: Date, now: Date): AppError {
  const minutes = Math.max(1, Math.ceil((until.getTime() - now.getTime()) / MIN_MS));
  return new AppError(
    423,
    'locked',
    `Too many wrong tries. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}, or use Forgot PIN.`,
  );
}

/** A real Argon2id hash of a random value, used to even out timing for unknown numbers. */
const DUMMY_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$npEdD8mJsX4cURISRPVXAg$bA1l1LczWgu6xj2kiCdJqvoBRafnVo/Ln2qSzfC2yt8';
