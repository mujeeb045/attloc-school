import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  and,
  auditLog,
  eq,
  isNull,
  offer,
  planPrice,
  platformAdmin,
  userAccount,
} from '@attloc/db';
import type { Auth } from '../src/auth.js';
import { pinToday } from '../src/modules/fees/util.js';
import { as, seedSchool, startHarness, type Harness } from './harness.js';

let h: Harness;
let owner: { userId: string };
let support: { userId: string };
let ownerMobile: string;
let schoolAdmin: Auth;

const TODAY = '2027-01-12';
const SEC = 1000;

const call = (who: object, method: string, url: string, payload?: object) =>
  h.app.inject({
    method: method as 'GET',
    url: `/v1${url}`,
    headers: as(who as Auth),
    ...(payload ? { payload } : {}),
  });

/** Ask for a code and return it with the challenge, as the Super Admin would type it. */
async function code() {
  // Codes are limited per mobile per hour: move the clock past that between changes.
  h.advance(61 * 60 * SEC);
  const res = await call(owner, 'POST', '/platform/confirm-code');
  expect(res.statusCode).toBe(200);
  return { challengeId: res.json().challengeId, otp: h.otp.sent.get(ownerMobile)! };
}

beforeAll(async () => {
  pinToday(TODAY);
  h = await startHarness();
  const tag = String(Date.now()).slice(-7);
  const people = await h.platform
    .insert(userAccount)
    .values([
      { mobile: `91${tag}1`, displayName: 'Owner' },
      { mobile: `91${tag}2`, displayName: 'Support' },
    ])
    .returning();
  ownerMobile = people[0]!.mobile;
  owner = { userId: people[0]!.id };
  support = { userId: people[1]!.id };
  await h.platform.insert(platformAdmin).values([
    { userId: owner.userId, role: 'owner' },
    { userId: support.userId, role: 'support' },
  ]);
  [schoolAdmin] = (await seedSchool(h.platform, [['admin']])).members as [Auth];
});

afterAll(async () => {
  pinToday(null);
  await h.close();
});

describe('Super Admin plans and offers (FR-BIL-07)', () => {
  it('shows the price list to Super Admins only', async () => {
    const res = await call(support, 'GET', '/platform/plans');
    expect(res.statusCode).toBe(200);
    const pro = res.json().plans.find((p: { code: string }) => p.code === 'pro_300');
    expect(pro.prices[0]).toMatchObject({ yearlyPricePaise: 1000000, inForce: true });
    expect((await call(schoolAdmin, 'GET', '/platform/plans')).statusCode).toBe(403);
    expect((await call(support, 'POST', '/platform/confirm-code')).statusCode).toBe(403);
  });

  it('changes a price from a date with a reason and a code, keeping the old one', async () => {
    const body = {
      planCode: 'pro_1500',
      yearlyPricePaise: 4000000,
      monthlyCredits: 800,
      reason: 'Yearly review',
    };
    // A rise needs 30 days' notice.
    const early = await call(owner, 'POST', '/platform/plan-prices', {
      ...body,
      validFrom: '2027-02-01',
      ...(await code()),
    });
    expect(early.statusCode).toBe(400);
    expect(early.json().message).toContain('2027-02-11');

    const wrong = await call(owner, 'POST', '/platform/plan-prices', {
      ...body,
      validFrom: '2027-03-01',
      ...(await code()),
      otp: '000000',
    });
    expect(wrong.statusCode).toBe(400);

    const ok = await call(owner, 'POST', '/platform/plan-prices', {
      ...body,
      validFrom: '2027-03-01',
      ...(await code()),
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().confirmedByOtpAt).toBeTruthy();
    const prices = await h.platform
      .select()
      .from(planPrice)
      .where(eq(planPrice.planCode, 'pro_1500'))
      .orderBy(planPrice.validFrom);
    expect(prices.map((p) => [p.validFrom, p.validTo, p.yearlyPricePaise])).toEqual([
      ['2026-12-01', '2027-02-28', 3600000],
      ['2027-03-01', null, 4000000],
    ]);
    // Today's price for schools is unchanged until 1 March.
    const plan = (await call(schoolAdmin, 'GET', '/billing/plan')).json();
    expect(plan.plans.find((p: { code: string }) => p.code === 'pro_1500').yearlyPricePaise).toBe(
      3600000,
    );
    const history = await h.platform
      .select()
      .from(auditLog)
      .where(and(isNull(auditLog.schoolId), eq(auditLog.entity, 'plan_price')));
    expect(history).toHaveLength(1);
    expect(history[0]!.changes).toMatchObject({ reason: 'Yearly review', plan: 'pro_1500' });
  });

  it('a code works once only', async () => {
    const c = await code();
    const body = {
      planCode: 'pro_500',
      yearlyPricePaise: 1500000,
      monthlyCredits: 250,
      validFrom: '2027-02-01',
      reason: 'Cheaper tier',
    };
    expect((await call(owner, 'POST', '/platform/plan-prices', { ...body, ...c })).statusCode).toBe(
      201,
    );
    const again = await call(owner, 'POST', '/platform/plan-prices', {
      ...body,
      validFrom: '2027-04-01',
      ...c,
    });
    expect(again.statusCode).toBe(400);
  });

  it('adds an offer with a coupon, and locks its terms once used', async () => {
    const res = await call(owner, 'POST', '/platform/offers', {
      code: 'diwali_2027',
      name: 'Diwali ₹2,000 off',
      kind: 'amount',
      value: 200000,
      firstYearOnly: true,
      appliesToPlans: ['pro_300'],
      newSchoolsOnly: false,
      couponCode: 'DIWALI27',
      validFrom: '2027-01-12',
      validTo: '2027-11-15',
      maxUses: 50,
      reason: 'Festival offer',
      ...(await code()),
    });
    expect(res.statusCode).toBe(201);
    const id = res.json().id;
    // Coupon offers are not shown to every school.
    const open = (await call(schoolAdmin, 'GET', '/billing/plan')).json().offers;
    expect(open.map((o: { code: string }) => o.code)).not.toContain('diwali_2027');

    await h.platform.update(offer).set({ usedCount: 1 }).where(eq(offer.id, id));
    const edit = await call(owner, 'PATCH', `/platform/offers/${id}`, {
      fields: { value: 300000 },
      reason: 'More off',
      ...(await code()),
    });
    expect(edit.statusCode).toBe(409);
    const end = await call(owner, 'PATCH', `/platform/offers/${id}`, {
      status: 'ended',
      reason: 'Season over',
      ...(await code()),
    });
    expect(end.statusCode).toBe(200);
    expect(end.json().status).toBe('ended');
  });

  it('sets a new top-up pack price', async () => {
    const res = await call(owner, 'POST', '/platform/credit-packs', {
      credits: 500,
      pricePaise: 22500,
      validityMonths: 12,
      validFrom: '2027-02-01',
      reason: 'Cheaper SMS rates',
      ...(await code()),
    });
    expect(res.statusCode).toBe(201);
    const packs = (await call(support, 'GET', '/platform/plans'))
      .json()
      .creditPacks.filter((p: { credits: number }) => p.credits === 500);
    expect(
      packs.map((p: { pricePaise: number; validTo: string | null }) => [p.pricePaise, p.validTo]),
    ).toEqual([
      [22500, null],
      [25000, '2027-01-31'],
    ]);
  });
});
