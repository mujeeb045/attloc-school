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

/** The parts of a Firebase service account key file the sender uses. */
export interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

type Fetch = typeof fetch;

/**
 * Firebase Cloud Messaging (HTTP v1). Signs in with the service account key (a short-lived
 * Google access token, renewed before it expires) and sends one message per phone. A token
 * Firebase no longer knows (app removed or data cleared) is reported as gone so it is cleared.
 */
export class FcmPushSender implements PushSender {
  readonly name = 'fcm';
  private token: { value: string; until: number } | null = null;

  constructor(
    private readonly account: ServiceAccount,
    private readonly fetchFn: Fetch = fetch,
  ) {}

  private async accessToken(): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    if (this.token && this.token.until > now + 60) return this.token.value;
    const { createSign } = await import('node:crypto');
    const b64 = (v: object | Buffer) =>
      (Buffer.isBuffer(v) ? v : Buffer.from(JSON.stringify(v))).toString('base64url');
    const head = b64({ alg: 'RS256', typ: 'JWT' });
    const claims = b64({
      iss: this.account.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    });
    const signature = createSign('RSA-SHA256')
      .update(`${head}.${claims}`)
      .sign(this.account.private_key)
      .toString('base64url');
    const res = await this.fetchFn('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: `${head}.${claims}.${signature}`,
      }),
    });
    if (!res.ok) throw new Error(`Firebase sign-in failed (${res.status})`);
    const j = (await res.json()) as { access_token: string; expires_in: number };
    this.token = { value: j.access_token, until: now + j.expires_in };
    return j.access_token;
  }

  async send(p: { token: string; title: string; body: string; data: Record<string, string> }) {
    let access: string;
    try {
      access = await this.accessToken();
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
    }
    const res = await this.fetchFn(
      `https://fcm.googleapis.com/v1/projects/${this.account.project_id}/messages:send`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${access}` },
        body: JSON.stringify({
          message: {
            token: p.token,
            notification: { title: p.title, body: p.body },
            data: p.data,
            android: { priority: 'high' },
          },
        }),
      },
    );
    const j = (await res.json().catch(() => ({}))) as {
      name?: string;
      error?: { status?: string; message?: string; details?: { errorCode?: string }[] };
    };
    if (res.ok) return { ok: true as const, id: j.name };
    const code = j.error?.details?.find((d) => d.errorCode)?.errorCode ?? j.error?.status ?? '';
    if (res.status === 401) this.token = null;
    return {
      ok: false as const,
      error: `${res.status} ${code} ${j.error?.message ?? ''}`.trim(),
      tokenGone: code === 'UNREGISTERED' || (res.status === 404 && code === 'NOT_FOUND'),
    };
  }
}

/** The worker's sender: Firebase when a key file is set, otherwise the log. */
export async function pushSenderFrom(
  env: { FIREBASE_SERVICE_ACCOUNT_FILE?: string },
  log: (msg: string) => void,
): Promise<PushSender> {
  if (!env.FIREBASE_SERVICE_ACCOUNT_FILE) return new LogPushSender(log);
  const { readFile } = await import('node:fs/promises');
  const account = JSON.parse(
    await readFile(env.FIREBASE_SERVICE_ACCOUNT_FILE, 'utf8'),
  ) as ServiceAccount;
  if (!account.project_id || !account.client_email || !account.private_key) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_FILE is not a Firebase service account key');
  }
  return new FcmPushSender(account);
}
