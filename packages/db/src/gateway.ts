import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/*
 * Payment gateway adapter (FR-FEE-10, FR-BIL-02). Razorpay is the planned gateway: an order
 * is created on the server, the parent pays in Razorpay's checkout, and the payment is
 * confirmed by a signature check (from the browser) or a signed webhook (from Razorpay).
 * Until the account exists the fake gateway stands in: same flow, our own test checkout
 * page, so switching is only server settings (PAYMENT_GATEWAY=razorpay plus the keys).
 */

export interface GatewayOrder {
  orderId: string;
  /** What the browser needs to open the checkout. */
  checkout: Record<string, string | number>;
}

export interface PaymentGateway {
  readonly name: string;
  createOrder(p: {
    amountPaise: number;
    receipt: string;
    notes: Record<string, string>;
    /** The school's own account at the gateway: the money is routed there. */
    accountId: string | null;
    /**
     * How much of the order goes on to the school's account. Defaults to the whole amount; a
     * convenience fee the parent pays stays with Attloc to cover the gateway's charge.
     */
    transferPaise?: number;
  }): Promise<GatewayOrder>;
  /** The checkout's success callback: is this signature really from the gateway? */
  verifyPayment(p: { orderId: string; paymentId: string; signature: string }): boolean;
  /** A server-to-server event: a paid order, or null if not ours or not a payment. */
  readWebhook(
    rawBody: string,
    signature: string,
  ): { orderId: string; paymentId: string; paid: boolean } | null;
}

const hmac = (secret: string, text: string) =>
  createHmac('sha256', secret).update(text).digest('hex');
const same = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Test gateway: orders and payments are made up here, signed with a local secret. The web
 * app's /pay/test page plays the checkout. Never accepts real money.
 */
export class FakeGateway implements PaymentGateway {
  readonly name = 'fake';
  constructor(private readonly secret: string) {}
  async createOrder(p: { amountPaise: number }): Promise<GatewayOrder> {
    const orderId = `fake_order_${randomBytes(8).toString('hex')}`;
    return { orderId, checkout: { gateway: 'fake', orderId, amountPaise: p.amountPaise } };
  }
  /** What the test checkout does when the parent taps Pay. */
  pay(orderId: string) {
    const paymentId = `fake_pay_${randomBytes(8).toString('hex')}`;
    return { paymentId, signature: hmac(this.secret, `${orderId}|${paymentId}`) };
  }
  verifyPayment(p: { orderId: string; paymentId: string; signature: string }) {
    return same(hmac(this.secret, `${p.orderId}|${p.paymentId}`), p.signature);
  }
  readWebhook() {
    return null;
  }
}

/**
 * Razorpay (https://razorpay.com/docs/api/orders/). Money is routed to the school's linked
 * account with Route transfers. Without a webhook secret (test mode before the server is
 * live) webhooks are refused and the checkout's signed callback alone confirms payments.
 * `pnpm --filter @attloc/api razorpay:check` tries the keys against Razorpay's test API.
 */
export class RazorpayGateway implements PaymentGateway {
  readonly name = 'razorpay';
  constructor(
    private readonly cfg: { keyId: string; keySecret: string; webhookSecret: string | null },
  ) {}
  async createOrder(p: {
    amountPaise: number;
    receipt: string;
    notes: Record<string, string>;
    accountId: string | null;
    transferPaise?: number;
  }): Promise<GatewayOrder> {
    const transfer = Math.min(p.transferPaise ?? p.amountPaise, p.amountPaise);
    const res = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Basic ${Buffer.from(`${this.cfg.keyId}:${this.cfg.keySecret}`).toString('base64')}`,
      },
      body: JSON.stringify({
        amount: p.amountPaise,
        currency: 'INR',
        receipt: p.receipt.slice(0, 40),
        notes: p.notes,
        ...(p.accountId
          ? { transfers: [{ account: p.accountId, amount: transfer, currency: 'INR' }] }
          : {}),
      }),
    });
    const body = (await res.json()) as { id?: string; error?: { description?: string } };
    if (!res.ok || !body.id) {
      throw new Error(`Razorpay order failed: ${body.error?.description ?? res.status}`);
    }
    return {
      orderId: body.id,
      checkout: {
        gateway: 'razorpay',
        key: this.cfg.keyId,
        orderId: body.id,
        amountPaise: p.amountPaise,
      },
    };
  }
  verifyPayment(p: { orderId: string; paymentId: string; signature: string }) {
    return same(hmac(this.cfg.keySecret, `${p.orderId}|${p.paymentId}`), p.signature);
  }
  readWebhook(rawBody: string, signature: string) {
    if (!this.cfg.webhookSecret) return null;
    if (!same(hmac(this.cfg.webhookSecret, rawBody), signature)) return null;
    const e = JSON.parse(rawBody) as {
      event?: string;
      payload?: { payment?: { entity?: { id: string; order_id: string } } };
    };
    const pay = e.payload?.payment?.entity;
    if (!pay?.order_id) return null;
    return {
      orderId: pay.order_id,
      paymentId: pay.id,
      paid: e.event === 'payment.captured' || e.event === 'order.paid',
    };
  }
}

/** Production without gateway keys: online payment is simply off (never the test one). */
export class NoGateway implements PaymentGateway {
  readonly name = 'none';
  async createOrder(): Promise<GatewayOrder> {
    throw new Error('Online payment is not set up.');
  }
  verifyPayment() {
    return false;
  }
  readWebhook() {
    return null;
  }
}

export interface GatewaySettings {
  NODE_ENV?: string;
  PAYMENT_GATEWAY?: string;
  RAZORPAY_KEY_ID?: string;
  RAZORPAY_KEY_SECRET?: string;
  RAZORPAY_WEBHOOK_SECRET?: string;
}

/**
 * The gateway the server settings choose: Razorpay when PAYMENT_GATEWAY=razorpay and both keys
 * are set (the webhook secret is optional), else the test gateway (never in production).
 */
export function gatewayFrom(env: GatewaySettings, fakeSecret: string): PaymentGateway {
  if (env.PAYMENT_GATEWAY === 'razorpay' && env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET) {
    return new RazorpayGateway({
      keyId: env.RAZORPAY_KEY_ID,
      keySecret: env.RAZORPAY_KEY_SECRET,
      webhookSecret: env.RAZORPAY_WEBHOOK_SECRET || null,
    });
  }
  // The test gateway lets anyone "pay" without money: never in production.
  if (env.NODE_ENV === 'production') return new NoGateway();
  return new FakeGateway(fakeSecret);
}

/**
 * What Razorpay takes on each way of paying, in basis points: its standard 2% plus 18% GST on
 * that, UPI included. Seen on test payments of all three (27 Dec 2026). Route's own charge for
 * the transfer to the school is not in here: add it once Razorpay has quoted it.
 */
export const GATEWAY_RATE_BPS = { upi: 236, card: 236, netbanking: 236 } as const;

export function convenienceFee(
  amountPaise: number,
  method: keyof typeof GATEWAY_RATE_BPS,
  bearer: 'school' | 'parents' | 'parents_cards_only',
): number {
  if (bearer === 'school') return 0;
  if (bearer === 'parents_cards_only' && method === 'upi') return 0;
  return Math.round((amountPaise * GATEWAY_RATE_BPS[method]) / 10_000);
}

/**
 * The gateway charge on fees the school covers (fee bearer 'school', or a method the school
 * doesn't pass on). Razorpay takes its charge from Attloc's account, so Attloc keeps this
 * much back from the transfer to the school (Mujeeb, 20 Dec 2026).
 */
export function schoolGatewayCharge(
  amountPaise: number,
  method: keyof typeof GATEWAY_RATE_BPS,
  bearer: 'school' | 'parents' | 'parents_cards_only',
): number {
  return (
    convenienceFee(amountPaise, method, 'parents') - convenienceFee(amountPaise, method, bearer)
  );
}
