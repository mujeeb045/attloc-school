import { describe, expect, it } from 'vitest';
import { FakeGateway, gatewayFrom, NoGateway, RazorpayGateway } from '../src/gateway.js';
import { logProviders, MetaWhatsAppSender, providersFrom } from '../src/providers.js';

describe('payment gateway choice', () => {
  it('uses the test gateway in development, never in production', () => {
    expect(gatewayFrom({}, 's')).toBeInstanceOf(FakeGateway);
    expect(gatewayFrom({ NODE_ENV: 'production' }, 's')).toBeInstanceOf(NoGateway);
    expect(
      gatewayFrom(
        {
          NODE_ENV: 'production',
          PAYMENT_GATEWAY: 'razorpay',
          RAZORPAY_KEY_ID: 'k',
          RAZORPAY_KEY_SECRET: 's',
          RAZORPAY_WEBHOOK_SECRET: 'w',
        },
        's',
      ),
    ).toBeInstanceOf(RazorpayGateway);
  });

  it('runs Razorpay without a webhook secret (test mode), refusing webhooks', () => {
    const g = gatewayFrom(
      { PAYMENT_GATEWAY: 'razorpay', RAZORPAY_KEY_ID: 'rzp_test_x', RAZORPAY_KEY_SECRET: 's' },
      's',
    );
    expect(g).toBeInstanceOf(RazorpayGateway);
    expect(g.readWebhook('{}', 'anything')).toBeNull();
    // Keys alone never switch it on: tests and dev keep the test gateway.
    expect(
      gatewayFrom({ RAZORPAY_KEY_ID: 'rzp_test_x', RAZORPAY_KEY_SECRET: 's' }, 's'),
    ).toBeInstanceOf(FakeGateway);
  });

  it('routes only the fees to the school, not the convenience fee', async () => {
    const sent: { url: string; body: unknown }[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      sent.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ id: 'order_T1' }), { status: 200 });
    }) as typeof fetch;
    try {
      const g = new RazorpayGateway({ keyId: 'rzp_test_x', keySecret: 's', webhookSecret: null });
      const o = await g.createOrder({
        amountPaise: 10_200,
        receipt: 'r',
        notes: {},
        accountId: 'acc_School',
        transferPaise: 10_000,
      });
      expect(o.orderId).toBe('order_T1');
      expect(sent[0]?.url).toBe('https://api.razorpay.com/v1/orders');
      expect(sent[0]?.body).toMatchObject({
        amount: 10_200,
        transfers: [{ account: 'acc_School', amount: 10_000, currency: 'INR' }],
      });
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('checks Razorpay signatures', () => {
    const g = new RazorpayGateway({ keyId: 'k', keySecret: 'secret', webhookSecret: 'w' });
    const fake = new FakeGateway('secret');
    const { paymentId, signature } = fake.pay('order_1');
    // Same HMAC rule: order_id|payment_id with the key secret.
    expect(g.verifyPayment({ orderId: 'order_1', paymentId, signature })).toBe(true);
    expect(g.verifyPayment({ orderId: 'order_2', paymentId, signature })).toBe(false);
  });
});

describe('message providers', () => {
  it('keeps log stand-ins until live keys are set', () => {
    expect(providersFrom({}).whatsapp.name).toBe('log');
    const live = providersFrom({
      MESSAGING_PROVIDER: 'live',
      WHATSAPP_PHONE_NUMBER_ID: '1',
      WHATSAPP_TOKEN: 't',
      EMAIL_FROM: 'no-reply@example.com',
    });
    expect([live.whatsapp.name, live.sms.name, live.email.name]).toEqual(['meta', 'none', 'ses']);
    expect(logProviders().email.name).toBe('log');
  });

  it('refuses SMS in live mode until DLT is set up, so nothing is marked sent', async () => {
    const live = providersFrom({ MESSAGING_PROVIDER: 'live' });
    const r = await live.sms.send({ mobile: '9000000001', template: 'attloc_urgent', vars: [] });
    expect(r).toEqual({ ok: false, error: 'SMS is not set up', permanent: true });
  });

  it('sends a sign-in code through a copy-code authentication template', async () => {
    const calls: { url: string; body: unknown }[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: { body: string }) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ messages: [{ id: 'wamid.1' }] }), { status: 200 });
    }) as unknown as typeof fetch;
    try {
      const wa = new MetaWhatsAppSender({ phoneNumberId: '123', token: 't' });
      const r = await wa.sendCode({ mobile: '9000000001', template: 'attloc_otp', code: '482915' });
      expect(r).toEqual({ ok: true, id: 'wamid.1' });
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(calls[0]!.url).toMatch(/\/123\/messages$/);
    expect(calls[0]!.body).toMatchObject({
      to: '919000000001',
      template: {
        name: 'attloc_otp',
        components: [
          { type: 'body', parameters: [{ type: 'text', text: '482915' }] },
          { type: 'button', sub_type: 'url', index: '0', parameters: [{ text: '482915' }] },
        ],
      },
    });
  });
});
