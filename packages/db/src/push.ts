import { and, asc, eq, inArray, isNull, isNotNull } from 'drizzle-orm';
import type { Db } from './client.js';
import { deviceSession } from './schema/auth.js';
import { message } from './schema/messaging.js';

/** Sends one push to one phone. Firebase in production (WBS 1.5.1); a log in development. */
export interface PushSender {
  readonly name: string;
  send(p: {
    token: string;
    title: string;
    body: string;
    data: Record<string, string>;
  }): Promise<{ ok: true; id?: string } | { ok: false; error: string; tokenGone?: boolean }>;
}

/** Development sender: prints the push and reports it sent. */
export class LogPushSender implements PushSender {
  readonly name = 'log';
  constructor(private readonly log: (msg: string) => void = () => undefined) {}
  async send(p: { token: string; title: string }) {
    this.log(`push to ${p.token.slice(0, 8)}…: ${p.title}`);
    return { ok: true as const };
  }
}

/**
 * Send queued push messages (oldest first, across schools; runs as the platform role).
 * A person with no signed-in app gets status no_app, which the app-first rules (CHG-03)
 * use later for SMS or WhatsApp fallback. Returns how many were handled.
 */
export async function sendQueuedPush(db: Db, sender: PushSender, limit = 500): Promise<number> {
  const queued = await db
    .select()
    .from(message)
    .where(
      and(eq(message.status, 'queued'), eq(message.channel, 'push'), isNotNull(message.userId)),
    )
    .orderBy(asc(message.createdAt))
    .limit(limit);
  if (queued.length === 0) return 0;
  const userIds = [...new Set(queued.map((m) => m.userId!))];
  const phones = await db
    .select({ userId: deviceSession.userId, token: deviceSession.pushToken })
    .from(deviceSession)
    .where(
      and(
        inArray(deviceSession.userId, userIds),
        isNull(deviceSession.revokedAt),
        isNotNull(deviceSession.pushToken),
        eq(deviceSession.platform, 'android'),
      ),
    );
  for (const m of queued) {
    const tokens = [...new Set(phones.filter((p) => p.userId === m.userId).map((p) => p.token!))];
    if (tokens.length === 0) {
      await db
        .update(message)
        .set({ status: 'no_app', provider: sender.name })
        .where(eq(message.id, m.id));
      continue;
    }
    let sent: string | undefined;
    let error = '';
    for (const token of tokens) {
      const r = await sender.send({
        token,
        title: m.title,
        body: m.body,
        data: { link: m.link ?? '', schoolId: m.schoolId, messageId: m.id },
      });
      if (r.ok) sent = r.id ?? 'ok';
      else {
        error = r.error;
        if (r.tokenGone) {
          await db
            .update(deviceSession)
            .set({ pushToken: null })
            .where(eq(deviceSession.pushToken, token));
        }
      }
    }
    await db
      .update(message)
      .set(
        sent
          ? { status: 'sent', sentAt: new Date(), provider: sender.name, providerMessageId: sent }
          : { status: 'failed', provider: sender.name, error },
      )
      .where(eq(message.id, m.id));
  }
  return queued.length;
}
