import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, platformAdmin, school, userAccount } from '@attloc/db';
import type { Auth } from '../src/auth.js';
import { financialYear, gstFor } from '../src/modules/billing/invoices.js';
import { pinToday } from '../src/modules/fees/util.js';
import { as, seedSchool, startHarness, type Harness } from './harness.js';

let h: Harness;
let owner: { userId: string };
let admin: Auth;
let other: Auth;

const TODAY = '2027-01-12';
const call = (who: object, method: string, url: string, payload?: object) =>
  h.app.inject({
    method: method as 'GET',
    url: `/v1${url}`,
    headers: as(who as Auth),
    ...(payload ? { payload } : {}),
  });

beforeAll(async () => {
  pinToday(TODAY);
  h = await startHarness();
  // GST-registered for these tests; the last test switches it off.
  h.app.seller.gstin = '36ABCDE1234F1Z5';
  const [u] = await h.platform
    .insert(userAccount)
    .values({ mobile: `92${String(Date.now()).slice(-8)}`, displayName: 'Owner' })
    .returning();
  owner = { userId: u!.id };
  await h.platform.insert(platformAdmin).values({ userId: u!.id, role: 'owner' });
  [admin] = (await seedSchool(h.platform, [['admin']])).members as [Auth];
  [other] = (await seedSchool(h.platform, [['admin']])).members as [Auth];
  await h.platform.update(school).set({ state: 'Telangana' }).where(eq(school.id, admin.schoolId));
  await h.platform.update(school).set({ state: 'Karnataka' }).where(eq(school.id, other.schoolId));
});

afterAll(async () => {
  pinToday(null);
  await h.close();
});

describe('GST and invoice numbers (FR-BIL-03)', () => {
  it('works GST back out of the price (prices include GST, CHG-20) and numbers by year', () => {
    expect(gstFor(1180000, 'Telangana', 'telangana')).toEqual({
      taxable: 1000000,
      cgst: 90000,
      sgst: 90000,
      igst: 0,
      total: 1180000,
    });
    expect(gstFor(1180000, 'Telangana', 'Karnataka').igst).toBe(180000);
    expect(gstFor(1180000, 'Telangana', 'Karnataka', false)).toEqual({
      taxable: 1180000,
      cgst: 0,
      sgst: 0,
      igst: 0,
      total: 1180000,
    });
    expect(financialYear('2027-03-31')).toBe('2026-27');
    expect(financialYear('2027-04-01')).toBe('2027-28');
  });
});

describe('Super Admin changes a school plan', () => {
  it('upgrades with the launch offer, issues the invoice and records payment', async () => {
    const res = await call(owner, 'POST', `/platform/schools/${admin.schoolId}/plan`, {
      planCode: 'pro_300',
      startsOn: TODAY,
      reason: 'Paid by bank transfer',
    });
    expect(res.statusCode).toBe(201);
    const inv = res.json().invoice;
    expect(inv).toMatchObject({
      invoiceNo: 'ATL/2026-27/00001',
      // ₹15,000 less 25% = ₹11,250, GST included: 9,533.90 + 9% + 9%.
      listPricePaise: 1500000,
      discountPaise: 375000,
      taxablePaise: 953390,
      cgstPaise: 85805,
      sgstPaise: 85805,
      totalPaise: 1125000,
      periodTo: '2028-01-11',
      status: 'issued',
    });
    // The school sees it, and is on Pro now.
    const plan = (await call(admin, 'GET', '/billing/plan')).json();
    expect(plan.current).toMatchObject({ code: 'pro_300', status: 'active' });
    const mine = (await call(admin, 'GET', '/billing/invoices')).json();
    expect(mine.map((i: { invoiceNo: string }) => i.invoiceNo)).toEqual(['ATL/2026-27/00001']);
    expect((await call(other, 'GET', `/billing/invoices/${inv.id}`)).statusCode).toBe(404);

    const paid = await call(owner, 'POST', `/platform/invoices/${inv.id}/payments`, {
      mode: 'bank_transfer',
      reference: 'UTR123',
      paidOn: TODAY,
    });
    expect(paid.statusCode).toBe(201);
    expect((await call(admin, 'GET', `/billing/invoices/${inv.id}`)).json()).toMatchObject({
      status: 'paid',
      paidOn: TODAY,
    });
  });

  it('credits unused days when moving up, and waits for renewal when moving down', async () => {
    const up = await call(owner, 'POST', `/platform/schools/${admin.schoolId}/plan`, {
      planCode: 'pro_500',
      startsOn: '2027-07-13',
      reason: 'More students',
    });
    expect(up.statusCode).toBe(201);
    const inv = up.json().invoice;
    // Paid ₹11,250 for 365 days; 183 days unused. No launch offer after the first paid year.
    expect(inv.discountPaise).toBe(0);
    expect(inv.prorataCreditPaise).toBe(Math.round((1125000 * 183) / 365));
    expect(inv.invoiceNo).toBe('ATL/2026-27/00002');

    const down = await call(owner, 'POST', `/platform/schools/${admin.schoolId}/plan`, {
      planCode: 'pro_300',
      startsOn: '2027-08-01',
      reason: 'Fewer students',
    });
    expect(down.statusCode).toBe(200);
    expect(down.json()).toEqual({ kind: 'downgrade_at_renewal', renewsOn: '2028-07-13' });
  });

  it('charges IGST to a school in another state, and only owners may change plans', async () => {
    const res = await call(owner, 'POST', `/platform/schools/${other.schoolId}/plan`, {
      planCode: 'pro_300',
      startsOn: TODAY,
      reason: 'New school',
    });
    expect(res.json().invoice).toMatchObject({
      igstPaise: 171610,
      cgstPaise: 0,
      totalPaise: 1125000,
    });
    expect(
      (
        await call(admin, 'POST', `/platform/schools/${other.schoolId}/plan`, {
          planCode: 'pro_500',
          startsOn: TODAY,
          reason: 'x'.repeat(5),
        })
      ).statusCode,
    ).toBe(403);
    const list = (await call(owner, 'GET', '/platform/schools')).json();
    expect(list.find((s: { id: string }) => s.id === other.schoolId).plan.code).toBe('pro_300');

    // Super Admin dashboard (FR-DSH-04): counts the plan and its monthly value.
    expect((await call(admin, 'GET', '/platform/dashboard')).statusCode).toBe(403);
    const dash = (await call(owner, 'GET', '/platform/dashboard')).json();
    expect(dash.schools).toBeGreaterThanOrEqual(2);
    expect(dash.byPlan.find((p: { code: string }) => p.code === 'pro_300').schools).toBeGreaterThan(
      0,
    );
    expect(dash.mrrPaise).toBeGreaterThan(0);
    expect(dash.messagesThisMonth).toBeTypeOf('object');
  });

  it('charges no GST while Attloc has no GSTIN, without touching earlier invoices', async () => {
    h.app.seller.gstin = null;
    const [third] = (await seedSchool(h.platform, [['admin']])).members as [Auth];
    await h.platform
      .update(school)
      .set({ state: 'Telangana' })
      .where(eq(school.id, third.schoolId));
    const res = await call(owner, 'POST', `/platform/schools/${third.schoolId}/plan`, {
      planCode: 'pro_300',
      startsOn: TODAY,
      reason: 'New school',
    });
    expect(res.statusCode).toBe(201);
    const inv = res.json().invoice;
    expect(inv).toMatchObject({ cgstPaise: 0, sgstPaise: 0, igstPaise: 0 });
    expect(inv.totalPaise).toBe(inv.taxablePaise);
    expect(inv.totalPaise).toBe(1125000); // same price for the school either way
    expect(inv.seller).toMatchObject({ gstin: null, gstRegistered: false });

    // The earlier invoice for the other school still shows its IGST.
    const before = (await call(owner, 'GET', `/platform/schools/${other.schoolId}`)).json();
    expect(before.invoices[0]).toMatchObject({ igstPaise: 171610 });
    h.app.seller.gstin = '36ABCDE1234F1Z5';
  });
});
