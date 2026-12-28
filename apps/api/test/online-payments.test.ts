import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  and,
  convenienceFee,
  schoolGatewayCharge,
  eq,
  guardian,
  message,
  payment,
  paymentOrder,
  RazorpayGateway,
  schoolMembership,
  schoolSubscription,
  studentDue,
  type PaymentGateway,
} from '@attloc/db';
import type { Auth } from '../src/auth.js';
import { pinToday } from '../src/modules/fees/util.js';
import { as, seedSchool, startHarness, type Harness } from './harness.js';

let h: Harness;
let admin: Auth;
let parent: Auth;
let other: Auth;
let kid: string;
let yearId: string;
const TODAY = '2027-01-12';

const call = (who: Auth, method: string, url: string, payload?: object) =>
  h.app.inject({
    method: method as 'GET',
    url: `/v1${url}`,
    headers: as(who),
    ...(payload ? { payload } : {}),
  });
const parentOf = async (mobile: string): Promise<Auth> => {
  const [g] = await h.platform
    .select({ userId: guardian.userId, membershipId: schoolMembership.id })
    .from(guardian)
    .innerJoin(
      schoolMembership,
      and(
        eq(schoolMembership.userId, guardian.userId),
        eq(schoolMembership.schoolId, guardian.schoolId),
      ),
    )
    .where(and(eq(guardian.schoolId, admin.schoolId), eq(guardian.mobile, mobile)));
  return {
    userId: g!.userId!,
    schoolId: admin.schoolId,
    membershipId: g!.membershipId,
    roles: ['parent'],
  };
};
const dues = () =>
  h.platform
    .select()
    .from(studentDue)
    .where(eq(studentDue.studentId, kid))
    .orderBy(studentDue.dueOn);

beforeAll(async () => {
  pinToday(TODAY);
  h = await startHarness();
  [admin] = (await seedSchool(h.platform, [['admin']])).members as [Auth];
  yearId = (await call(admin, 'POST', '/academic-years', { startYear: 2026 })).json().id;
  const classId = (await call(admin, 'POST', '/classes', { names: ['7'] })).json()[0].id;
  const sectionId = (
    await call(admin, 'POST', '/sections', { academicYearId: yearId, classId, name: 'A' })
  ).json().id;
  const base = 9855500000 + Math.floor(Math.random() * 9000) * 10;
  for (const [name, mobile] of [
    ['Nikhil', base + 1],
    ['Omar', base + 2],
  ] as const) {
    const r = await call(admin, 'POST', '/students', {
      firstName: name,
      admittedOn: '2026-06-01',
      enrolment: { classId, sectionId },
      guardians: [{ relation: 'mother', name: `${name} mother`, mobile: String(mobile) }],
    });
    if (name === 'Nikhil') kid = r.json().id;
  }
  parent = await parentOf(String(base + 1));
  other = await parentOf(String(base + 2));
  for (const p of [parent, other]) {
    const c = (await call(p, 'GET', '/parent/consent')).json();
    await call(p, 'POST', '/parent/consent', {
      noticeVersion: c.notice.version,
      whatsapp: false,
      sms: false,
    });
  }
  await h.platform.insert(studentDue).values(
    [
      ['Term 2 tuition', '2026-10-15', 1_000_000],
      ['Term 3 tuition', '2027-01-15', 1_000_000],
    ].map(([label, dueOn, amountPaise]) => ({
      schoolId: admin.schoolId,
      studentId: kid,
      academicYearId: yearId,
      label: label as string,
      dueOn: dueOn as string,
      amountPaise: amountPaise as number,
    })),
  );
});

afterAll(async () => {
  pinToday(null);
  await h.close();
});

describe('online fee payment (FR-FEE-10/11, CHG-19)', () => {
  it('is offered only on Pro and once the school switches it on', async () => {
    const before = (await call(parent, 'GET', `/parent/children/${kid}/pay`)).json();
    expect(before).toMatchObject({ available: false });
    expect(before.dues).toHaveLength(2);

    await h.platform.insert(schoolSubscription).values({
      schoolId: admin.schoolId,
      planCode: 'pro_300',
      status: 'active',
      startsOn: '2026-04-01',
      endsOn: '2027-03-31',
      source: 'upgrade',
    });
    expect((await call(parent, 'GET', `/parent/children/${kid}/pay`)).json().available).toBe(false);
    const set = await call(admin, 'PUT', '/payment-settings', {
      onlineOn: true,
      feeBearer: 'parents_cards_only',
    });
    expect(set.statusCode).toBe(200);
    expect((await call(admin, 'GET', '/payment-settings')).json()).toMatchObject({
      onlineOn: true,
      gateway: 'fake',
    });
    expect((await call(parent, 'GET', `/parent/children/${kid}/pay`)).json().available).toBe(true);
    // Only a child's own parent can pay for them.
    expect((await call(other, 'GET', `/parent/children/${kid}/pay`)).statusCode).toBe(404);
  });

  it('charges cards a convenience fee when the school passes it on, but not UPI', () => {
    expect(convenienceFee(1_000_000, 'upi', 'parents_cards_only')).toBe(0);
    expect(convenienceFee(1_000_000, 'card', 'parents_cards_only')).toBe(23_600);
    expect(convenienceFee(1_000_000, 'card', 'school')).toBe(0);
    // What the school covers is kept back from its transfer instead.
    expect(schoolGatewayCharge(1_000_000, 'card', 'school')).toBe(23_600);
    expect(schoolGatewayCharge(1_000_000, 'upi', 'school')).toBe(23_600);
    expect(schoolGatewayCharge(1_000_000, 'upi', 'parents_cards_only')).toBe(23_600);
    expect(convenienceFee(1_000_000, 'upi', 'parents')).toBe(23_600);
    expect(schoolGatewayCharge(1_000_000, 'card', 'parents_cards_only')).toBe(0);
    expect(schoolGatewayCharge(1_000_000, 'card', 'parents')).toBe(0);
  });

  it('records the payment once, with receipt and confirmation, after a good signature', async () => {
    const [d1] = await dues();
    const start = await call(parent, 'POST', `/parent/children/${kid}/pay`, {
      dueIds: [d1!.id],
      method: 'card',
    });
    expect(start.statusCode).toBe(201);
    const order = start.json();
    expect(order).toMatchObject({
      amountPaise: 1_000_000,
      convenienceFeePaise: 23_600,
      totalPaise: 1_023_600,
    });
    expect(order.checkout.gateway).toBe('fake');

    const bad = await call(parent, 'POST', '/parent/payments/confirm', {
      orderId: order.orderId,
      gatewayPaymentId: 'fake_pay_123',
      signature: 'x'.repeat(64),
    });
    expect(bad.statusCode).toBe(400);

    const paid = (
      await call(parent, 'POST', `/parent/test-gateway/${order.orderId}`, { outcome: 'pay' })
    ).json();
    const confirm = () =>
      call(parent, 'POST', '/parent/payments/confirm', {
        orderId: order.orderId,
        gatewayPaymentId: paid.paymentId,
        signature: paid.signature,
      });
    const r1 = await confirm();
    expect(r1.statusCode).toBe(200);
    expect(r1.json().receiptNo).toMatch(/\/000001$/);
    // A second confirmation (or the webhook) changes nothing.
    expect((await confirm()).json().receiptNo).toBe(r1.json().receiptNo);

    const pays = await h.platform.select().from(payment).where(eq(payment.studentId, kid));
    expect(pays).toHaveLength(1);
    expect(pays[0]).toMatchObject({
      mode: 'online',
      amountPaise: 1_000_000,
      convenienceFeePaise: 23_600,
      reference: paid.paymentId,
    });
    expect((await dues())[0]!.status).toBe('paid');
    const receipts = await h.platform
      .select()
      .from(message)
      .where(and(eq(message.studentId, kid), eq(message.purpose, 'receipt')));
    expect(receipts).toHaveLength(1);

    const check = (await call(admin, 'GET', '/online-payments')).json().orders;
    expect(check[0]).toMatchObject({
      status: 'paid',
      studentName: 'Nikhil',
      totalPaise: 1_023_600,
      gatewayFeePaise: 0,
    });
  });

  it('flags a payment for the office when the fee was paid another way meanwhile', async () => {
    const [, d2] = await dues();
    const start = (
      await call(parent, 'POST', `/parent/children/${kid}/pay`, { dueIds: [d2!.id], method: 'upi' })
    ).json();
    expect(start.convenienceFeePaise).toBe(0);
    // The office records 4,000 against Term 3 before the parent finishes.
    await call(admin, 'POST', '/payments', {
      studentId: kid,
      amountPaise: 400_000,
      mode: 'cash',
    });
    const paid = (
      await call(parent, 'POST', `/parent/test-gateway/${start.orderId}`, { outcome: 'pay' })
    ).json();
    const r = await call(parent, 'POST', '/parent/payments/confirm', {
      orderId: start.orderId,
      gatewayPaymentId: paid.paymentId,
      signature: paid.signature,
    });
    // ₹10,000 paid but only ₹6,000 owed: the office sorts it out (refund outside the app).
    expect(r.json().receiptId).toBeNull();
    const [o] = await h.platform
      .select()
      .from(paymentOrder)
      .where(eq(paymentOrder.id, start.orderId));
    expect(o).toMatchObject({ status: 'paid', paymentId: null });
    expect(o!.error).toContain('Paid but not applied');
  });

  it('confirms from a signed Razorpay webhook too', async () => {
    const secret = 'whsec_test_123456';
    const rzp = new RazorpayGateway({ keyId: 'rzp_test', keySecret: 'k', webhookSecret: secret });
    const real = h.app.gateway;
    const [, d2] = await dues();
    const [o] = await h.platform
      .insert(paymentOrder)
      .values({
        schoolId: admin.schoolId,
        studentId: kid,
        userId: parent.userId,
        allocations: [{ studentDueId: d2!.id, amountPaise: 600_000 }],
        amountPaise: 600_000,
        totalPaise: 600_000,
        method: 'upi',
        gateway: 'razorpay',
        gatewayOrderId: 'order_TEST1',
      })
      .returning();
    (h.app as { gateway: PaymentGateway }).gateway = rzp;
    try {
      const body = JSON.stringify({
        event: 'payment.captured',
        payload: { payment: { entity: { id: 'pay_TEST1', order_id: 'order_TEST1' } } },
      });
      const sig = createHmac('sha256', secret).update(body).digest('hex');
      const hook = (signature: string) =>
        h.app.inject({
          method: 'POST',
          url: '/v1/public/gateway/webhook',
          headers: { 'content-type': 'application/json', 'x-razorpay-signature': signature },
          payload: body,
        });
      expect((await hook('0'.repeat(64))).statusCode).toBe(400);
      expect((await hook(sig)).statusCode).toBe(200);
      expect((await hook(sig)).statusCode).toBe(200);
    } finally {
      (h.app as { gateway: PaymentGateway }).gateway = real;
    }
    const [after] = await h.platform.select().from(paymentOrder).where(eq(paymentOrder.id, o!.id));
    expect(after).toMatchObject({ status: 'paid', gatewayPaymentId: 'pay_TEST1' });
    expect(after!.paymentId).not.toBeNull();
    expect((await dues())[1]!.status).toBe('paid');
  });
});
