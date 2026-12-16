import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  and,
  currentPlan,
  eq,
  invoice,
  platformAdmin,
  renewPlans,
  school,
  schoolSubscription,
  suspendUnpaid,
  userAccount,
} from '@attloc/db';
import type { Auth } from '../src/auth.js';
import { pinToday } from '../src/modules/fees/util.js';
import { as, seedSchool, startHarness, type Harness } from './harness.js';

let h: Harness;
let owner: { userId: string };
let a: Auth;
let b: Auth;

// A year of its own, so invoice numbers don't clash with invoices.test.ts (shared database).
const TODAY = '2029-01-12';
const call = (who: object, method: string, url: string, payload?: object) =>
  h.app.inject({
    method: method as 'GET',
    url: `/v1${url}`,
    headers: as(who as Auth),
    ...(payload ? { payload } : {}),
  });
const subsOf = (schoolId: string) =>
  h.platform
    .select()
    .from(schoolSubscription)
    .where(eq(schoolSubscription.schoolId, schoolId))
    .orderBy(schoolSubscription.startsOn);

beforeAll(async () => {
  pinToday(TODAY);
  h = await startHarness();
  const [u] = await h.platform
    .insert(userAccount)
    .values({ mobile: `93${String(Date.now()).slice(-8)}`, displayName: 'Owner' })
    .returning();
  owner = { userId: u!.id };
  await h.platform.insert(platformAdmin).values({ userId: u!.id, role: 'owner' });
  [a] = (await seedSchool(h.platform, [['admin']])).members as [Auth];
  [b] = (await seedSchool(h.platform, [['admin']])).members as [Auth];
  for (const s of [a, b]) {
    const r = await call(owner, 'POST', `/platform/schools/${s.schoolId}/plan`, {
      planCode: 'pro_300',
      startsOn: TODAY,
      reason: 'Signed up',
    });
    expect(r.statusCode).toBe(201);
  }
});

afterAll(async () => {
  pinToday(null);
  await h.close();
});

describe('unpaid invoices (rule: Free 15 days after the due date)', () => {
  it('suspends the year once 15 days past due, and payment restores it', async () => {
    // Issued 12 Jan 2029, due 27 Jan: still Pro on 11 Feb, Free from 12 Feb.
    // Files run one after another on a shared database; check these two schools, not totals.
    await suspendUnpaid(h.platform, '2029-02-11');
    expect((await subsOf(a.schoolId))[0]!.status).toBe('active');
    await suspendUnpaid(h.platform, '2029-02-12');
    expect((await subsOf(a.schoolId))[0]!.status).toBe('suspended');
    expect((await subsOf(b.schoolId))[0]!.status).toBe('suspended');
    expect((await currentPlan(h.platform, a.schoolId, '2029-02-12')).code).toBe('free');

    const [inv] = await h.platform.select().from(invoice).where(eq(invoice.schoolId, a.schoolId));
    const paid = await call(owner, 'POST', `/platform/invoices/${inv!.id}/payments`, {
      mode: 'bank_transfer',
      paidOn: '2029-02-12',
    });
    expect(paid.statusCode).toBe(201);
    expect((await currentPlan(h.platform, a.schoolId, '2029-02-12')).code).toBe('pro_300');
    expect((await currentPlan(h.platform, b.schoolId, '2029-02-12')).code).toBe('free');
  });
});

describe('renewals', () => {
  it('invoices next year 15 days before the end, once, on the plan chosen for renewal', async () => {
    // School A's paid year ends 11 Jan 2030.
    await renewPlans(h.platform, h.app.seller, '2029-12-26');
    expect(await subsOf(a.schoolId)).toHaveLength(1);
    await h.platform
      .update(schoolSubscription)
      .set({ pendingPlanCode: 'pro_300' })
      .where(eq(schoolSubscription.schoolId, a.schoolId));
    await renewPlans(h.platform, h.app.seller, '2029-12-27');
    await renewPlans(h.platform, h.app.seller, '2029-12-28'); // once only
    expect(await subsOf(a.schoolId)).toHaveLength(2);
    expect(await subsOf(b.schoolId)).toHaveLength(1); // suspended for non-payment: no renewal
    const subs = await subsOf(a.schoolId);
    expect(subs.at(-1)).toMatchObject({
      planCode: 'pro_300',
      source: 'renewal',
      startsOn: '2030-01-12',
      endsOn: '2031-01-11',
      discountPaise: 0, // no launch offer after the first paid year
    });
    const [renewal] = await h.platform
      .select()
      .from(invoice)
      .where(eq(invoice.id, subs.at(-1)!.invoiceId!));
    expect(renewal).toMatchObject({ dueOn: '2030-01-12', issuedOn: '2029-12-27' });
  });
});

describe('corrections and suspension (Super Admin)', () => {
  it('cancels an unpaid invoice and credits a paid one, never both ways', async () => {
    const [unpaid] = await h.platform
      .select()
      .from(invoice)
      .where(eq(invoice.schoolId, b.schoolId));
    const [paid] = await h.platform
      .select()
      .from(invoice)
      .where(and(eq(invoice.schoolId, a.schoolId), eq(invoice.status, 'paid')));
    const reason = { reason: 'Issued by mistake', endPlan: true };

    expect(
      (await call(owner, 'POST', `/platform/invoices/${paid!.id}/cancel`, reason)).statusCode,
    ).toBe(400);
    const cancelled = await call(owner, 'POST', `/platform/invoices/${unpaid!.id}/cancel`, reason);
    expect(cancelled.json()).toEqual({ id: unpaid!.id, status: 'cancelled' });
    expect((await subsOf(b.schoolId))[0]!.status).toBe('cancelled');

    expect(
      (await call(owner, 'POST', `/platform/invoices/${unpaid!.id}/credit-note`, reason))
        .statusCode,
    ).toBe(400);
    const note = await call(owner, 'POST', `/platform/invoices/${paid!.id}/credit-note`, {
      reason: 'Wrong plan',
      endPlan: false,
    });
    expect(note.statusCode).toBe(201);
    expect(note.json()).toMatchObject({
      kind: 'credit_note',
      invoiceNo: 'ATL/CN/2028-29/00001',
      correctsInvoiceId: paid!.id,
      totalPaise: paid!.totalPaise,
    });
    expect(
      (await call(owner, 'POST', `/platform/invoices/${paid!.id}/credit-note`, reason)).statusCode,
    ).toBe(400);
    expect(
      (await call(a, 'POST', `/platform/invoices/${paid!.id}/credit-note`, reason)).statusCode,
    ).toBe(403);
  });

  it('suspends and restores a school', async () => {
    const off = await call(owner, 'POST', `/platform/schools/${b.schoolId}/status`, {
      status: 'suspended',
      reason: 'Asked to pause',
    });
    expect(off.json()).toEqual({ id: b.schoolId, status: 'suspended' });
    const [s] = await h.platform.select().from(school).where(eq(school.id, b.schoolId));
    expect(s!.status).toBe('suspended');
    // A suspended school gets no renewal.
    expect(
      (
        await call(owner, 'POST', `/platform/schools/${b.schoolId}/status`, {
          status: 'suspended',
          reason: 'Again',
        })
      ).statusCode,
    ).toBe(400);
    const on = await call(owner, 'POST', `/platform/schools/${b.schoolId}/status`, {
      status: 'active',
      reason: 'Back',
    });
    expect(on.json().status).toBe('active');
  });
});
