import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  billingPayment,
  creditBalance,
  eq,
  invoice,
  RazorpayGateway,
  type PaymentGateway,
} from '@attloc/db';
import type { Auth } from '../src/auth.js';
import { pinToday } from '../src/modules/fees/util.js';
import { as, seedSchool, startHarness, type Harness } from './harness.js';

let h: Harness;
let admin: Auth;
let accountant: Auth;
let other: Auth;
// A financial year of its own, so invoice numbers don't clash with other files.
const TODAY = '2032-03-10';

const call = (who: Auth, method: string, url: string, payload?: object) =>
  h.app.inject({
    method: method as 'GET',
    url: `/v1${url}`,
    headers: as(who),
    ...(payload ? { payload } : {}),
  });

beforeAll(async () => {
  pinToday(TODAY);
  h = await startHarness();
  [admin, accountant] = (await seedSchool(h.platform, [['admin'], ['accountant']])).members as [
    Auth,
    Auth,
  ];
  [other] = (await seedSchool(h.platform, [['admin']])).members as [Auth];
});

afterAll(async () => {
  pinToday(null);
  await h.close();
});

describe('a school upgrading and paying online (FR-BIL-02)', () => {
  let invoiceId: string;

  it('lets an Admin choose Pro: on Pro today, with an invoice due in 15 days', async () => {
    expect(
      (await call(accountant, 'POST', '/billing/upgrade', { planCode: 'pro_300' })).statusCode,
    ).toBe(403);
    const r = await call(admin, 'POST', '/billing/upgrade', { planCode: 'pro_300' });
    expect(r.statusCode).toBe(201);
    const inv = r.json().invoice;
    // CHG-20 price, GST included; no launch offer after 30 Sep 2027.
    expect(inv).toMatchObject({ totalPaise: 1_500_000, dueOn: '2032-03-25', status: 'issued' });
    invoiceId = inv.id;
    expect((await call(admin, 'GET', '/billing/plan')).json().current.code).toBe('pro_300');
  });

  it('pays the invoice through the gateway, once', async () => {
    // Another school cannot pay (or see) this invoice.
    expect((await call(other, 'POST', `/billing/invoices/${invoiceId}/pay`)).statusCode).toBe(404);
    const start = await call(accountant, 'POST', `/billing/invoices/${invoiceId}/pay`);
    expect(start.statusCode).toBe(201);
    const { paymentId, checkout } = start.json();
    expect(checkout).toMatchObject({ gateway: 'fake', amountPaise: 1_500_000 });

    const bad = await call(accountant, 'POST', '/billing/payments/confirm', {
      paymentId,
      gatewayPaymentId: 'fake_pay_1',
      signature: 'y'.repeat(64),
    });
    expect(bad.statusCode).toBe(400);

    const paid = (await call(accountant, 'POST', `/billing/test-gateway/${paymentId}`)).json();
    const confirm = () =>
      call(accountant, 'POST', '/billing/payments/confirm', {
        paymentId,
        gatewayPaymentId: paid.paymentId,
        signature: paid.signature,
      });
    expect((await confirm()).json()).toMatchObject({ status: 'paid', invoiceId });
    expect((await confirm()).statusCode).toBe(200);
    const [inv] = await h.platform.select().from(invoice).where(eq(invoice.id, invoiceId));
    expect(inv).toMatchObject({ status: 'paid', paidOn: TODAY });
    const pays = await h.platform
      .select()
      .from(billingPayment)
      .where(eq(billingPayment.invoiceId, invoiceId));
    expect(pays.map((p) => p.status)).toEqual(['paid']);
    // Paid invoices cannot be paid again.
    expect((await call(admin, 'POST', `/billing/invoices/${invoiceId}/pay`)).statusCode).toBe(400);
  });

  it('settles a top-up pack from a signed gateway webhook, adding the credits', async () => {
    const packs = (await call(admin, 'GET', '/billing/plan')).json().creditPacks;
    const order = await call(admin, 'POST', `/billing/credit-packs/${packs[0].id}/order`);
    expect(order.statusCode).toBe(201);
    const secret = 'whsec_billing_1234';
    const real = h.app.gateway;
    const rzp = new RazorpayGateway({ keyId: 'rzp_test', keySecret: 'k', webhookSecret: secret });
    (h.app as { gateway: PaymentGateway }).gateway = rzp;
    try {
      // The real gateway's order call is not made here: insert the pending payment directly.
      const [p] = await h.platform
        .insert(billingPayment)
        .values({
          schoolId: admin.schoolId,
          invoiceId: order.json().id,
          mode: 'online',
          gatewayOrderId: 'order_BILL1',
          amountPaise: order.json().totalPaise,
          paidOn: TODAY,
          status: 'pending',
          createdBy: admin.userId,
        })
        .returning();
      const body = JSON.stringify({
        event: 'payment.captured',
        payload: { payment: { entity: { id: 'pay_BILL1', order_id: 'order_BILL1' } } },
      });
      const r = await h.app.inject({
        method: 'POST',
        url: '/v1/public/gateway/webhook',
        headers: {
          'content-type': 'application/json',
          'x-razorpay-signature': createHmac('sha256', secret).update(body).digest('hex'),
        },
        payload: body,
      });
      expect(r.statusCode).toBe(200);
      const [after] = await h.platform
        .select()
        .from(billingPayment)
        .where(eq(billingPayment.id, p!.id));
      expect(after!.status).toBe('paid');
    } finally {
      (h.app as { gateway: PaymentGateway }).gateway = real;
    }
    expect((await creditBalance(h.platform, admin.schoolId, TODAY)).topup).toBe(500);
  });
});
