import { randomBytes } from 'node:crypto';
import { and, eq, inArray, isNotNull, lte, sql } from 'drizzle-orm';
import type { Db, Tx } from './client.js';

type Q = Db | Tx;
import { appInvite } from './schema/invites.js';
import { schoolMembership } from './schema/membership.js';
import { message, notificationSetting } from './schema/messaging.js';
import { school } from './schema/platform.js';
import { guardian, student, studentGuardian } from './schema/students.js';

/* App install invitations (FR-NOT-11). See schema/invites.ts. */

/** Days from one message to the next: the invitation, then three reminders. */
export const INVITE_GAPS = [3, 7, 14] as const;
export const MAX_INVITES = INVITE_GAPS.length + 1;

export interface InviteLinks {
  /** Where parents get the app (Play Store page, or the web app until it is listed). */
  app: string;
  /** Base of the stop link; the token is added as ?t=. */
  stop: string;
}

export const DEFAULT_INVITE_LINKS: InviteLinks = {
  app: 'https://attloc.com/app',
  stop: 'https://attloc.com/stop',
};

const addDays = (d: string, n: number) =>
  new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export const newStopToken = () => randomBytes(18).toString('base64url');

async function settingsFor(db: Q, schoolId: string) {
  const [s] = await db
    .select()
    .from(notificationSetting)
    .where(eq(notificationSetting.schoolId, schoolId));
  return { on: s?.appInvitesOn ?? true, onAdd: s?.inviteOnAddStudent ?? true };
}

/**
 * A parent gets invitations only after a recorded, not withdrawn WhatsApp opt-in for one of
 * their children (28 Dec 2026, from the legal research: no WhatsApp without consent).
 */
const whatsappOptIn = (guardianId: unknown) =>
  sql`exists (select 1 from consent_record c where c.guardian_id = ${guardianId} and c.purpose = 'whatsapp' and c.withdrawn_at is null)`;

/**
 * Bring the invitation list up to date: a row for every opted-in parent number of a current
 * student whose login has not been used yet (sent at once, or held if the school chose that), and
 * parents who have since signed in marked joined.
 */
export async function syncInvites(db: Q, today: string, schoolId?: string): Promise<number> {
  const missing = await db
    .selectDistinct({ schoolId: guardian.schoolId, guardianId: guardian.id })
    .from(guardian)
    .innerJoin(studentGuardian, eq(studentGuardian.guardianId, guardian.id))
    .innerJoin(student, eq(student.id, studentGuardian.studentId))
    .innerJoin(school, eq(school.id, guardian.schoolId))
    .innerJoin(
      schoolMembership,
      and(
        eq(schoolMembership.userId, guardian.userId),
        eq(schoolMembership.schoolId, guardian.schoolId),
      ),
    )
    .where(
      and(
        isNotNull(guardian.userId),
        eq(school.status, 'active'),
        eq(student.status, 'active'),
        eq(studentGuardian.receivesMessages, true),
        eq(schoolMembership.status, 'invited'),
        schoolId ? eq(guardian.schoolId, schoolId) : undefined,
        sql`not exists (select 1 from app_invite i where i.guardian_id = ${guardian.id})`,
        whatsappOptIn(guardian.id),
      ),
    );
  const settings = new Map<string, { on: boolean; onAdd: boolean }>();
  for (const m of missing) {
    if (!settings.has(m.schoolId)) settings.set(m.schoolId, await settingsFor(db, m.schoolId));
    const s = settings.get(m.schoolId)!;
    const send = s.on && s.onAdd;
    await db
      .insert(appInvite)
      .values({
        schoolId: m.schoolId,
        guardianId: m.guardianId,
        status: send ? 'inviting' : 'held',
        nextOn: send ? today : null,
        stopToken: newStopToken(),
      })
      .onConflictDoNothing();
  }
  // Signed in since: nothing more to send.
  await db.execute(sql`
    update app_invite i set status = 'joined', next_on = null, updated_at = now()
    from guardian g, school_membership sm
    where g.id = i.guardian_id and sm.user_id = g.user_id and sm.school_id = i.school_id
      and sm.status = 'active' and i.status in ('held', 'inviting', 'exhausted')
      ${schoolId ? sql`and i.school_id = ${schoolId}` : sql``}`);
  return missing.length;
}

/**
 * Daily: queue the invitations and reminders due today, on WhatsApp, paid by Attloc. The
 * worker sends them like other paid messages, without taking the school's credits.
 */
export async function queueInvites(
  db: Q,
  today: string,
  links: InviteLinks = DEFAULT_INVITE_LINKS,
  schoolId?: string,
): Promise<number> {
  await syncInvites(db, today, schoolId);
  const due = await db
    .select({ invite: appInvite, userId: guardian.userId, schoolName: school.name })
    .from(appInvite)
    .innerJoin(guardian, eq(guardian.id, appInvite.guardianId))
    .innerJoin(school, eq(school.id, appInvite.schoolId))
    .where(
      and(
        eq(appInvite.status, 'inviting'),
        lte(appInvite.nextOn, today),
        // Checked again at sending time, in case the opt-in was withdrawn.
        whatsappOptIn(appInvite.guardianId),
        schoolId ? eq(appInvite.schoolId, schoolId) : undefined,
      ),
    );
  const off = new Set<string>();
  for (const schoolId of new Set(due.map((d) => d.invite.schoolId))) {
    if (!(await settingsFor(db, schoolId)).on) off.add(schoolId);
  }
  let n = 0;
  for (const d of due) {
    const inv = d.invite;
    if (off.has(inv.schoolId)) continue;
    const kids = await db
      .select({ id: student.id, firstName: student.firstName })
      .from(studentGuardian)
      .innerJoin(student, eq(student.id, studentGuardian.studentId))
      .where(and(eq(studentGuardian.guardianId, inv.guardianId), eq(student.status, 'active')))
      .orderBy(student.firstName);
    if (kids.length === 0) continue;
    const names = kids.map((k) => k.firstName).join(' and ');
    const reminder = inv.sentCount > 0;
    await db.transaction(async (tx) => {
      await tx.insert(message).values({
        schoolId: inv.schoolId,
        userId: d.userId,
        guardianId: inv.guardianId,
        studentId: kids[0]!.id,
        channel: 'whatsapp',
        purpose: 'app_invite',
        paidBy: 'attloc',
        title: reminder ? `Reminder: get the ${d.schoolName} app` : `Get the ${d.schoolName} app`,
        body:
          `${d.schoolName} sends notices, attendance and fees for ${names} on the Attloc app. ` +
          `Install it from ${links.app} and sign in with this mobile number. ` +
          `To stop these invitations: ${links.stop}?t=${inv.stopToken}`,
        link: `${links.stop}?t=${inv.stopToken}`,
      });
      const sent = inv.sentCount + 1;
      const last = sent >= MAX_INVITES;
      await tx
        .update(appInvite)
        .set({
          sentCount: sent,
          lastSentAt: new Date(),
          status: last ? 'exhausted' : 'inviting',
          nextOn: last ? null : addDays(today, INVITE_GAPS[sent - 1]!),
          updatedAt: new Date(),
        })
        .where(eq(appInvite.id, inv.id));
    });
    n += 1;
  }
  return n;
}

/** The parent's stop link. Returns false if the link is not known. */
export async function optOutOfInvites(db: Db, token: string): Promise<boolean> {
  const rows = await db
    .update(appInvite)
    .set({ status: 'opted_out', nextOn: null, optedOutAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(appInvite.stopToken, token),
        inArray(appInvite.status, ['held', 'inviting', 'exhausted']),
      ),
    )
    .returning({ id: appInvite.id });
  if (rows.length > 0) {
    // Anything still waiting to go is dropped.
    const [inv] = await db.select().from(appInvite).where(eq(appInvite.stopToken, token));
    await db
      .update(message)
      .set({ status: 'skipped', error: 'opted_out' })
      .where(
        and(
          eq(message.guardianId, inv!.guardianId),
          eq(message.purpose, 'app_invite'),
          eq(message.status, 'queued'),
        ),
      );
    return true;
  }
  const [known] = await db
    .select({ id: appInvite.id })
    .from(appInvite)
    .where(eq(appInvite.stopToken, token));
  return !!known;
}

/** Links from server settings (APP_INSTALL_URL, INVITE_STOP_URL), else attloc.com pages. */
export function inviteLinksFrom(env: { APP_INSTALL_URL?: string; INVITE_STOP_URL?: string }) {
  return {
    app: env.APP_INSTALL_URL || DEFAULT_INVITE_LINKS.app,
    stop: env.INVITE_STOP_URL || DEFAULT_INVITE_LINKS.stop,
  };
}
