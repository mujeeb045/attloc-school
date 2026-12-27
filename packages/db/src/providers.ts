import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';

/*
 * Message providers (CHG-05): SMS through an MSG91-type gateway on Attloc's DLT
 * registration, WhatsApp through Meta's Cloud API, email through Amazon SES. Each is an
 * adapter; until the accounts exist the "log" adapters stand in, so switching to the real
 * provider is only a matter of server settings (MESSAGING_PROVIDER=live plus the keys).
 */

export type SendResult =
  { ok: true; id: string } | { ok: false; error: string; permanent: boolean };

export interface SmsSender {
  readonly name: string;
  /** DLT needs a registered template per message kind; `vars` fill its blanks in order. */
  send(p: { mobile: string; template: string; vars: string[] }): Promise<SendResult>;
}

export interface WhatsAppSender {
  readonly name: string;
  /** Business-initiated WhatsApp messages must use a template Meta has approved. */
  send(p: { mobile: string; template: string; vars: string[] }): Promise<SendResult>;
}

export interface EmailSender {
  readonly name: string;
  send(p: { to: string; subject: string; text: string }): Promise<SendResult>;
}

export interface MessageProviders {
  sms: SmsSender;
  whatsapp: WhatsAppSender;
  email: EmailSender;
}

/** Stand-ins: write what would be sent to the log and report success. */
export function logProviders(log: (msg: string) => void = () => undefined): MessageProviders {
  let n = 0;
  const ok = (): SendResult => ({ ok: true, id: `log-${Date.now()}-${++n}` });
  const tail = (m: string) => `******${m.slice(-4)}`;
  return {
    sms: {
      name: 'log',
      send: async (p) => (
        log(`sms to ${tail(p.mobile)} [${p.template}] ${p.vars.join(' | ')}`),
        ok()
      ),
    },
    whatsapp: {
      name: 'log',
      send: async (p) => (
        log(`whatsapp to ${tail(p.mobile)} [${p.template}] ${p.vars.join(' | ')}`),
        ok()
      ),
    },
    email: {
      name: 'log',
      send: async (p) => (log(`email to ${p.to.replace(/^[^@]+/, '***')}: ${p.subject}`), ok()),
    },
  };
}

const toE164India = (mobile: string) => (mobile.startsWith('91') ? mobile : `91${mobile}`);

async function postJson(url: string, headers: Record<string, string>, body: unknown) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Some gateways answer plain text.
  }
  return { status: res.status, json, text };
}

/**
 * Meta WhatsApp Cloud API. Templates must be approved in Meta's WhatsApp Manager under the
 * same names (attloc_message, attloc_urgent, ...), language English, body variables {{1}}...
 * Not yet tried against the live API: check on the first real send (WBS 1.5.4).
 */
export class MetaWhatsAppSender implements WhatsAppSender {
  readonly name = 'meta';
  constructor(
    private readonly cfg: { phoneNumberId: string; token: string; apiVersion?: string },
  ) {}
  async send(p: { mobile: string; template: string; vars: string[] }): Promise<SendResult> {
    const v = this.cfg.apiVersion ?? 'v21.0';
    const r = await postJson(
      `https://graph.facebook.com/${v}/${this.cfg.phoneNumberId}/messages`,
      { authorization: `Bearer ${this.cfg.token}` },
      {
        messaging_product: 'whatsapp',
        to: toE164India(p.mobile),
        type: 'template',
        template: {
          name: p.template,
          language: { code: 'en' },
          components: [
            { type: 'body', parameters: p.vars.map((text) => ({ type: 'text', text })) },
          ],
        },
      },
    );
    const id = (r.json as { messages?: { id: string }[] } | null)?.messages?.[0]?.id;
    if (r.status < 300 && id) return { ok: true, id };
    return { ok: false, error: r.text.slice(0, 300), permanent: r.status >= 400 && r.status < 500 };
  }

  /**
   * A sign-in code through an AUTHENTICATION template with a copy-code button. Meta fixes
   * the wording ("<code> is your verification code"); the code goes in the body and again in
   * the button, which Meta stores as a URL button. Codes go only to the phone, not to linked
   * devices.
   */
  async sendCode(p: { mobile: string; template: string; code: string }): Promise<SendResult> {
    const v = this.cfg.apiVersion ?? 'v21.0';
    const r = await postJson(
      `https://graph.facebook.com/${v}/${this.cfg.phoneNumberId}/messages`,
      { authorization: `Bearer ${this.cfg.token}` },
      {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: toE164India(p.mobile),
        type: 'template',
        template: {
          name: p.template,
          language: { code: 'en' },
          components: [
            { type: 'body', parameters: [{ type: 'text', text: p.code }] },
            {
              type: 'button',
              sub_type: 'url',
              index: '0',
              parameters: [{ type: 'text', text: p.code }],
            },
          ],
        },
      },
    );
    const id = (r.json as { messages?: { id: string }[] } | null)?.messages?.[0]?.id;
    if (r.status < 300 && id) return { ok: true, id };
    return { ok: false, error: r.text.slice(0, 300), permanent: r.status >= 400 && r.status < 500 };
  }
}

/**
 * MSG91 Flow API: each DLT template is a "flow" with its own id, set per message kind in
 * SMS_TEMPLATES (JSON: {"urgent":"<flow id>", ...}); variables go as var1, var2...
 * Not yet tried against the live API: check on the first real send (WBS 1.5.4).
 */
export class Msg91SmsSender implements SmsSender {
  readonly name = 'msg91';
  constructor(private readonly cfg: { authKey: string; flows: Record<string, string> }) {}
  async send(p: { mobile: string; template: string; vars: string[] }): Promise<SendResult> {
    const flow = this.cfg.flows[p.template];
    if (!flow)
      return { ok: false, error: `No DLT template set for ${p.template}`, permanent: true };
    const recipient: Record<string, string> = { mobiles: toE164India(p.mobile) };
    p.vars.forEach((v, i) => (recipient[`var${i + 1}`] = v));
    const r = await postJson(
      'https://control.msg91.com/api/v5/flow/',
      { authkey: this.cfg.authKey },
      { template_id: flow, short_url: '0', recipients: [recipient] },
    );
    const ok = (r.json as { type?: string } | null)?.type === 'success';
    if (r.status < 300 && ok) {
      return { ok: true, id: (r.json as { message?: string }).message ?? 'msg91' };
    }
    return { ok: false, error: r.text.slice(0, 300), permanent: r.status >= 400 && r.status < 500 };
  }
}

/**
 * Amazon SES (Mumbai) for email (CHG-05: Pro, no credits, fair use). The sending address
 * (EMAIL_FROM, e.g. no-reply@attloc.com) must be verified in SES first. Credentials come
 * from the server's AWS settings. Not yet tried against SES: check at WBS 1.5.4.
 */
export class SesEmailSender implements EmailSender {
  readonly name = 'ses';
  private readonly ses: SESv2Client;
  constructor(
    private readonly from: string,
    region = 'ap-south-1',
  ) {
    this.ses = new SESv2Client({ region });
  }
  async send(p: { to: string; subject: string; text: string }): Promise<SendResult> {
    try {
      const r = await this.ses.send(
        new SendEmailCommand({
          FromEmailAddress: this.from,
          Destination: { ToAddresses: [p.to] },
          Content: {
            Simple: {
              Subject: { Data: p.subject.slice(0, 200), Charset: 'UTF-8' },
              Body: { Text: { Data: p.text, Charset: 'UTF-8' } },
            },
          },
        }),
      );
      return { ok: true, id: r.MessageId ?? 'ses' };
    } catch (e) {
      const err = e as { name?: string; message?: string; $metadata?: { httpStatusCode?: number } };
      const status = err.$metadata?.httpStatusCode ?? 500;
      return {
        ok: false,
        error: `${err.name}: ${err.message}`.slice(0, 300),
        permanent: status < 500,
      };
    }
  }
}

/** Settings that choose the providers. Missing keys keep the log stand-in for that channel. */
export interface ProviderSettings {
  MESSAGING_PROVIDER?: string;
  WHATSAPP_PHONE_NUMBER_ID?: string;
  WHATSAPP_TOKEN?: string;
  MSG91_AUTH_KEY?: string;
  SMS_TEMPLATES?: string;
  EMAIL_FROM?: string;
  AWS_REGION?: string;
}

/**
 * In live mode a channel without its account refuses every message, so nothing is marked as
 * sent and credits are refunded. SMS stays like this until DLT is registered (put off on
 * 27 Dec 2026).
 */
const notSetUp = (name: string, what: string) => ({
  name,
  send: async (): Promise<SendResult> => ({
    ok: false,
    error: `${what} is not set up`,
    permanent: true,
  }),
});

export function providersFrom(
  env: ProviderSettings,
  log: (msg: string) => void = () => undefined,
): MessageProviders {
  const fake = logProviders(log);
  if (env.MESSAGING_PROVIDER !== 'live') return fake;
  return {
    whatsapp:
      env.WHATSAPP_PHONE_NUMBER_ID && env.WHATSAPP_TOKEN
        ? new MetaWhatsAppSender({
            phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID,
            token: env.WHATSAPP_TOKEN,
          })
        : notSetUp('none', 'WhatsApp'),
    sms: env.MSG91_AUTH_KEY
      ? new Msg91SmsSender({
          authKey: env.MSG91_AUTH_KEY,
          flows: JSON.parse(env.SMS_TEMPLATES || '{}') as Record<string, string>,
        })
      : notSetUp('none', 'SMS'),
    email: env.EMAIL_FROM
      ? new SesEmailSender(env.EMAIL_FROM, env.AWS_REGION)
      : notSetUp('none', 'Email'),
  };
}
