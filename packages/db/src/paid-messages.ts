import { and, asc, eq, gte, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { refundCredits, useCredits } from './credits.js';
import { currentPlan } from './plans.js';
import type { MessageProviders, SendResult } from './providers.js';
import { message, notificationSetting } from './schema/messaging.js';
import { school, userAccount } from './schema/platform.js';
import { consentRecord } from './schema/privacy.js';
import { guardian } from './schema/students.js';

/*
 * WhatsApp, SMS and email messages (CHG-03, CHG-05, FR-NOT-07). Push stays first: these go
 * only on Pro, only to parents who have not turned the channel off, and each WhatsApp or SMS
 * message takes one credit from the school's wallet (email takes none). A message the
 * worker cannot send is marked 'skipped' with the reason, so the delivery report says why.
 */

/** Credits one message costs on each channel. */
export const CREDIT_COST = { push: 0, email: 0, whatsapp: 1, sms: 1 } as const;

/** Template names: the same names must be approved in Meta and registered on DLT. */
export const TEMPLATES: Record<string, string> = {
  notice: 'attloc_notice',
  alert: 'attloc_absence',
  fee_reminder: 'attloc_fee_reminder',
  receipt: 'attloc_receipt',
  urgent: 'attloc_urgent',
  app_invite: 'attloc_app_invite',
};

/**
 * Every template ends with this line, because Attloc's one shared number serves all schools
 * and nobody reads replies there (Mujeeb, 20 Dec 2026): "This number does not take replies.
 * To contact {{1}}, call {{4}}." Variable 4 is the school's phone from its settings. Full
 * wording to submit to Meta and DLT: docs/message-templates.md.
 */
export const NO_REPLY_FALLBACK = 'the school office';

/** How long a push message may sit unread before its WhatsApp copy goes (CHG-03). */
export const FALLBACK_AFTER_MINUTES = 10;

/** WhatsApp template values may not hold new lines, tabs or long runs of spaces. */
export const templateText = (s: string, max = 900) =>
  s
    .replace(/[\r\n\t]+/g, ' · ')
    .replace(/ {4,}/g, '   ')
    .slice(0, max);

const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

/** Has this parent agreed to (and not withdrawn) messages on this channel for this child? */
async function hasConsent(
  db: Db,
  guardianId: string,
  studentId: string | null,
  channel: 'whatsapp' | 'sms',
): Promise<boolean> {
  const [row] = await db
    .select({ id: consentRecord.id })
    .from(consentRecord)
    .where(
      and(
        eq(consentRecord.guardianId, guardianId),
        studentId ? eq(consentRecord.studentId, studentId) : undefined,
        eq(consentRecord.purpose, channel),
        isNull(consentRecord.withdrawnAt),
      ),
    )
    .limit(1);
  return !!row;
}

type Paid = typeof message.$inferSelect;

async function skip(db: Db, id: string, error: string) {
  await db.update(message).set({ status: 'skipped', error }).where(eq(message.id, id));
}

/** Send queued WhatsApp, SMS and email messages. Returns how many were looked at. */
export async function sendQueuedPaid(
  db: Db,
  providers: MessageProviders,
  opts: { today?: string; limit?: number } = {},
): Promise<number> {
  const day = opts.today ?? today();
  const queued = await db
    .select()
    .from(message)
    .where(
      and(eq(message.status, 'queued'), inArray(message.channel, ['whatsapp', 'sms', 'email'])),
    )
    .orderBy(asc(message.createdAt))
    .limit(opts.limit ?? 200);
  const plans = new Map<string, boolean>();
  const names = new Map<string, string>();
  const phones = new Map<string, string>();
  for (const m of queued) {
    if (!plans.has(m.schoolId)) {
      const p = await currentPlan(db, m.schoolId, day);
      plans.set(m.schoolId, p.isPro);
      const [s] = await db
        .select({ name: school.name, phone: school.phone })
        .from(school)
        .where(eq(school.id, m.schoolId));
      names.set(m.schoolId, s?.name ?? 'School');
      phones.set(m.schoolId, s?.phone?.trim() || NO_REPLY_FALLBACK);
    }
    await sendOne(db, providers, m, {
      pro: plans.get(m.schoolId)!,
      schoolName: names.get(m.schoolId)!,
      schoolPhone: phones.get(m.schoolId)!,
      today: day,
    });
  }
  return queued.length;
}

async function sendOne(
  db: Db,
  providers: MessageProviders,
  m: Paid,
  ctx: { pro: boolean; schoolName: string; schoolPhone: string; today: string },
) {
  // App invitations are Attloc's own messages: every plan, no credits, sent before the
  // parent has signed in (so before any in-app consent); the stop link opts them out.
  const attlocPays = m.paidBy === 'attloc';
  // Free plan: no WhatsApp, SMS or email (CHG-05); OTP goes through the login service.
  if (!ctx.pro && !attlocPays) return skip(db, m.id, 'not_pro');

  // Who it goes to: a parent's number on their record, or a staff member's login number.
  let mobile: string | null = null;
  let email: string | null = null;
  if (m.guardianId) {
    const [g] = await db.select().from(guardian).where(eq(guardian.id, m.guardianId));
    mobile = g?.mobile ?? null;
    email = g?.email ?? null;
  } else if (m.userId) {
    const [u] = await db.select().from(userAccount).where(eq(userAccount.id, m.userId));
    mobile = u?.mobile ?? null;
  }

  if (m.channel === 'email') {
    if (!email) return skip(db, m.id, 'no_email');
    return finish(db, m, providers.email.name, () =>
      providers.email.send({
        to: email!,
        subject: `${ctx.schoolName}: ${m.title}`,
        text: m.body,
      }),
    );
  }

  const channel = m.channel as 'whatsapp' | 'sms';
  if (!mobile) return skip(db, m.id, 'no_mobile');
  // Parents choose WhatsApp and SMS for themselves (DPDP consent, privacy page).
  if (!attlocPays && m.guardianId && !(await hasConsent(db, m.guardianId, m.studentId, channel))) {
    return skip(db, m.id, 'opted_out');
  }
  const cost = attlocPays ? 0 : CREDIT_COST[channel];
  const paid = await db.transaction(async (tx) => {
    const ok = await useCredits(tx, m.schoolId, cost, ctx.today, m.id);
    if (ok) await tx.update(message).set({ credits: cost }).where(eq(message.id, m.id));
    return ok;
  });
  if (!paid) return skip(db, m.id, 'no_credits');

  const sender = channel === 'whatsapp' ? providers.whatsapp : providers.sms;
  const vars = [
    templateText(ctx.schoolName, 60),
    templateText(m.title, 120),
    templateText(m.body, channel === 'sms' ? 120 : 900),
    templateText(ctx.schoolPhone, 40),
  ];
  return finish(
    db,
    m,
    sender.name,
    () => sender.send({ mobile: mobile!, template: TEMPLATES[m.purpose] ?? 'attloc_notice', vars }),
    cost > 0,
  );
}

async function finish(
  db: Db,
  m: Paid,
  provider: string,
  send: () => Promise<SendResult>,
  charged = false,
) {
  let r: SendResult;
  try {
    r = await send();
  } catch (e) {
    r = { ok: false, error: e instanceof Error ? e.message : String(e), permanent: false };
  }
  if (r.ok) {
    await db
      .update(message)
      .set({ status: 'sent', sentAt: new Date(), provider, providerMessageId: r.id, error: null })
      .where(eq(message.id, m.id));
    return;
  }
  // The provider refused it: give the credits back. A passing fault is tried again on the
  // next run, up to an hour after it was queued; then it counts as failed.
  await db.transaction(async (tx) => {
    if (charged) await refundCredits(tx, m.id);
    const stale = Date.now() - m.createdAt.getTime() > 60 * 60_000;
    await tx
      .update(message)
      .set(
        r.permanent || stale
          ? { status: 'failed', provider, error: r.error, credits: 0 }
          : { provider, error: r.error, credits: 0 },
      )
      .where(eq(message.id, m.id));
  });
}

/**
 * App first, then WhatsApp (CHG-03): absence alerts, payment confirmations and urgent
 * notices that reached no app, or sat unread for 10 minutes, get one WhatsApp copy (urgent
 * ones go by SMS to parents who turned WhatsApp off but kept SMS). Pro only, and only where
 * the school switched it on in Settings > Messages (urgent always).
 */
export async function queueFallbacks(db: Db, now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - FALLBACK_AFTER_MINUTES * 60_000);
  const since = new Date(now.getTime() - 24 * 60 * 60_000);
  const day = new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
  const rows = await db
    .select()
    .from(message)
    .where(
      and(
        eq(message.channel, 'push'),
        inArray(message.purpose, ['alert', 'receipt', 'urgent']),
        sql`${message.guardianId} is not null`,
        gte(message.createdAt, since),
        isNull(message.readAt),
        or(
          eq(message.status, 'no_app'),
          and(inArray(message.status, ['sent', 'delivered']), lt(message.sentAt, before)),
        ),
        sql`not exists (select 1 from message f where f.fallback_of = ${message.id})`,
        // A notice already sent on WhatsApp as well needs no second copy.
        sql`not exists (select 1 from message w where w.notice_id = ${message.noticeId} and w.user_id = ${message.userId} and w.channel <> 'push')`,
        sql`not exists (select 1 from notice_read r where r.notice_id = ${message.noticeId} and r.user_id = ${message.userId})`,
      ),
    )
    .orderBy(asc(message.createdAt))
    .limit(500);
  const settings = new Map<string, { alerts: boolean; receipts: boolean; pro: boolean }>();
  let n = 0;
  for (const m of rows) {
    // Only absence alerts escalate; concern alerts stay in the app.
    if (m.purpose === 'alert' && !m.link?.includes('/attendance')) continue;
    if (!settings.has(m.schoolId)) {
      const [s] = await db
        .select()
        .from(notificationSetting)
        .where(eq(notificationSetting.schoolId, m.schoolId));
      const p = await currentPlan(db, m.schoolId, day);
      settings.set(m.schoolId, {
        alerts: s?.absenceEscalateWhatsapp ?? false,
        receipts: s?.whatsappReceiptsOn ?? false,
        pro: p.isPro,
      });
    }
    const s = settings.get(m.schoolId)!;
    if (!s.pro) continue;
    if (m.purpose === 'alert' && !s.alerts) continue;
    if (m.purpose === 'receipt' && !s.receipts) continue;
    let channel: 'whatsapp' | 'sms' = 'whatsapp';
    if (!(await hasConsent(db, m.guardianId!, m.studentId, 'whatsapp'))) {
      if (m.purpose !== 'urgent' || !(await hasConsent(db, m.guardianId!, m.studentId, 'sms')))
        continue;
      channel = 'sms';
    }
    await db.insert(message).values({
      schoolId: m.schoolId,
      noticeId: m.noticeId,
      userId: m.userId,
      studentId: m.studentId,
      guardianId: m.guardianId,
      channel,
      purpose: m.purpose,
      isUrgent: m.isUrgent,
      studentDueId: m.studentDueId,
      title: m.title,
      body: m.body,
      link: m.link,
      fallbackOf: m.id,
    });
    n += 1;
  }
  return n;
}
