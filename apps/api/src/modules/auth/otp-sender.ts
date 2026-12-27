import type { MetaWhatsAppSender, SmsSender } from '@attloc/db';
/**
 * Sends sign-in and confirmation codes. Production uses WhatsApp (Mujeeb, 27 Dec 2026: DLT
 * put off). The SMS sender stays for when DLT is registered. Development logs codes; tests
 * keep them in memory. Production refuses to start without a real sender.
 */
export interface OtpSender {
  /** Where the person should look for the code; the sign-in screen says so. */
  readonly via: 'whatsapp' | 'sms';
  send(mobile: string, code: string): Promise<void>;
}

/** Development only: writes the code to the server console so you can sign in locally. */
export class ConsoleOtpSender implements OtpSender {
  readonly via = 'whatsapp';
  async send(mobile: string, code: string): Promise<void> {
    process.stdout.write(`[dev] OTP for ******${mobile.slice(-4)}: ${code}\n`);
  }
}

/** Tests: remembers the last code sent to each number. */
export class MemoryOtpSender implements OtpSender {
  readonly via = 'whatsapp';
  readonly sent = new Map<string, string>();
  async send(mobile: string, code: string): Promise<void> {
    this.sent.set(mobile, code);
  }
}

/**
 * Sign-in codes by SMS through MSG91 on Attloc's DLT registration (CHG-05): the DLT OTP
 * template's flow id is SMS_TEMPLATES.attloc_otp, with the code as its first variable.
 */
export class SmsOtpSender implements OtpSender {
  readonly via = 'sms';
  constructor(private readonly sms: SmsSender) {}
  async send(mobile: string, code: string): Promise<void> {
    const r = await this.sms.send({ mobile, template: 'attloc_otp', vars: [code] });
    if (!r.ok) throw new Error(`OTP SMS failed: ${r.error}`);
  }
}

/** Sign-in codes on WhatsApp: Meta authentication template WHATSAPP_OTP_TEMPLATE (attloc_otp). */
export class WhatsAppOtpSender implements OtpSender {
  readonly via = 'whatsapp';
  constructor(
    private readonly wa: Pick<MetaWhatsAppSender, 'sendCode'>,
    private readonly template = 'attloc_otp',
  ) {}
  async send(mobile: string, code: string): Promise<void> {
    const r = await this.wa.sendCode({ mobile, template: this.template, code });
    if (!r.ok) throw new Error(`OTP WhatsApp failed: ${r.error}`);
  }
}
