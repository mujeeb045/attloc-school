import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  and,
  eq,
  guardian,
  message,
  payment,
  schoolMembership,
  schoolSubscription,
  studentDue,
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
  const classId = (await call(admin, 'POST', '/classes', { names: ['8'] })).json()[0].id;
  const sectionId = (
    await call(admin, 'POST', '/sections', { academicYearId: yearId, classId, name: 'A' })
  ).json().id;
  const base = 9866600000 + Math.floor(Math.random() * 9000) * 10;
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

const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010806000000' +
    '1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082',
  'hex',
);

describe('direct UPI fee payment (decided 27 Dec 2026)', () => {
  it('needs Pro and the school UPI ID, then gives a QR code and UPI link for the exact fees', async () => {
    const [d1] = await dues();
    const ask = () => call(parent, 'POST', `/parent/children/${kid}/upi`, { dueIds: [d1!.id] });
    expect((await ask()).statusCode).toBe(409);
    await h.platform.insert(schoolSubscription).values({
      schoolId: admin.schoolId,
      planCode: 'pro_300',
      status: 'active',
      startsOn: '2026-04-01',
      endsOn: '2027-03-31',
      source: 'upgrade',
    });
    expect((await ask()).json().error).toBe('not_available');
    const bad = await call(admin, 'PUT', '/payment-settings/upi', { upiId: 'not a upi id' });
    expect(bad.statusCode).toBe(400);
    const set = await call(admin, 'PUT', '/payment-settings/upi', {
      upiId: 'school@okaxis',
      payeeName: 'Test School',
    });
    expect(set.json()).toMatchObject({ upiId: 'school@okaxis', payeeName: 'Test School' });

    const pay = (await call(parent, 'GET', `/parent/children/${kid}/pay`)).json();
    expect(pay.upi).toMatchObject({ available: true });
    // Razorpay fee payment is not offered when it's switched off on the server.
    const r = await ask();
    expect(r.statusCode).toBe(200);
    expect(r.json().amountPaise).toBe(1_000_000);
    expect(r.json().link).toMatch(
      /^upi:\/\/pay\?pa=school%40okaxis&pn=Test%20School&am=10000.00&cu=INR&tn=Fees%20/,
    );
    expect(r.json().qrPng).toMatch(/^data:image\/png;base64,/);
    expect(
      (await call(other, 'POST', `/parent/children/${kid}/upi`, { dueIds: [d1!.id] })).statusCode,
    ).toBe(404);
  });

  it('records nothing until the office confirms, then makes the receipt', async () => {
    const [d1] = await dues();
    const none = await call(parent, 'POST', `/parent/children/${kid}/upi-claims`, {
      dueIds: [d1!.id],
    });
    expect(none.statusCode).toBe(400);
    const c = await call(parent, 'POST', `/parent/children/${kid}/upi-claims`, {
      dueIds: [d1!.id],
      upiRef: '4123 4567 8901',
    });
    expect(c.statusCode).toBe(201);
    // One claim at a time per child, and no payment yet.
    expect(
      (
        await call(parent, 'POST', `/parent/children/${kid}/upi-claims`, {
          dueIds: [d1!.id],
          upiRef: '999988887777',
        })
      ).json().error,
    ).toBe('claim_waiting');
    expect(await h.platform.select().from(payment).where(eq(payment.studentId, kid))).toHaveLength(
      0,
    );

    const list = (await call(admin, 'GET', '/upi-claims')).json().claims;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      upiRef: '412345678901',
      amountPaise: 1_000_000,
      hasScreenshot: false,
    });
    expect((await call(parent, 'GET', '/upi-claims')).statusCode).toBe(403);

    const ok = await call(admin, 'POST', `/upi-claims/${c.json().id}/confirm`, {});
    expect(ok.statusCode).toBe(200);
    expect(ok.json().receiptId).toBeTruthy();
    const [p] = await h.platform.select().from(payment).where(eq(payment.studentId, kid));
    expect(p).toMatchObject({ mode: 'upi', reference: '412345678901', amountPaise: 1_000_000 });
    expect((await dues())[0]!.status).toBe('paid');
    // Deciding twice is refused.
    expect(
      (await call(admin, 'POST', `/upi-claims/${c.json().id}/reject`, { reason: 'late' }))
        .statusCode,
    ).toBe(400);
  });

  it('blocks a reference number used before, and lets the office reject with a reason', async () => {
    const [, d2] = await dues();
    const again = await call(parent, 'POST', `/parent/children/${kid}/upi-claims`, {
      dueIds: [d2!.id],
      upiRef: '412345678901',
    });
    expect(again.json().error).toBe('reference_used');

    const up = await h.app.inject({
      method: 'POST',
      url: '/v1/uploads?kind=photo',
      headers: { ...as(parent), 'content-type': 'image/png', 'x-file-name': 'paid.png' },
      payload: PNG,
    });
    const c = await call(parent, 'POST', `/parent/children/${kid}/upi-claims`, {
      dueIds: [d2!.id],
      screenshotFileId: up.json().fileId,
    });
    expect(c.statusCode).toBe(201);
    const shot = await call(admin, 'GET', `/upi-claims/${c.json().id}/screenshot`);
    expect(shot.statusCode).toBe(200);
    expect(shot.headers['content-type']).toBe('image/png');

    const no = await call(admin, 'POST', `/upi-claims/${c.json().id}/reject`, {
      reason: 'No such payment in our bank account',
    });
    expect(no.json().status).toBe('rejected');
    const [m] = await h.platform
      .select()
      .from(message)
      .where(and(eq(message.userId, parent.userId), eq(message.purpose, 'alert')));
    expect(m!.body).toContain('No such payment in our bank account');
    const mine = (await call(parent, 'GET', `/parent/children/${kid}/upi-claims`)).json().claims;
    expect(mine.map((x: { status: string }) => x.status)).toEqual(['rejected', 'confirmed']);
    expect((await dues())[1]!.status).toBe('open');
  });
});
