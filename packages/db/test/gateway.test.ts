import { describe, expect, it } from 'vitest';
import { FakeGateway, gatewayFrom, NoGateway, RazorpayGateway } from '../src/gateway.js';
import { logProviders, providersFrom } from '../src/providers.js';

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
    expect([live.whatsapp.name, live.sms.name, live.email.name]).toEqual(['meta', 'log', 'ses']);
    expect(logProviders().email.name).toBe('log');
  });
});
