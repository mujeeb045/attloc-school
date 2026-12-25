import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  and,
  consentRecord,
  creditBalance,
  creditEntry,
  eq,
  grantMonthlyBundles,
  guardian,
  invoice,
  logProviders,
  message,
  notificationSetting,
  platformAdmin,
  queueFallbacks,
  schoolSubscription,
  sendQueuedPaid,
  studentGuardian,
  userAccount,
  type MessageProviders,
} from '@attloc/db';
import type { Auth } from '../src/auth.js';
import { pinToday } from '../src/modules/fees/util.js';
import { as, seedSchool, startHarness, type Harness } from './harness.js';

let h: Harness;
let admin: Auth;
let teacher: Auth;
let freeAdmin: Auth;
let owner: { userId: string };
let sectionId: string;
const kids: Record<string, string> = {};

// A year of its own, so invoice numbers don't clash with other files (shared database).
const TODAY = '2030-02-12';
const call = (who: object, method: string, url: string, payload?: object) =>
  h.app.inject({
    method: method as 'GET',
    url: `/v1${url}`,
    headers: as(who as Auth),
    ...(payload ? { payload } : {}),
  });

const sent: string[] = [];
const providers: MessageProviders = logProviders((m) => sent.push(m));

/** Parents (guardian rows) of a child, father first. */
const parentsOf = (studentId: string) =>
  h.platform
    .select({ id: guardian.id, userId: guardian.userId, relation: studentGuardian.relation })
    .from(studentGuardian)
    .innerJoin(guardian, eq(guardian.id, studentGuardian.guardianId))
    .where(eq(studentGuardian.studentId, studentId))
    .orderBy(studentGuardian.relation);

async function agree(studentId: string, purposes: ('whatsapp' | 'sms')[], who = 'father') {
  const g = (await parentsOf(studentId)).find((p) => p.relation === who)!;
  for (const purpose of purposes) {
    await h.platform.insert(consentRecord).values({
      schoolId: admin.schoolId,
      guardianId: g.id,
      studentId,
      userId: g.userId!,
      noticeVersion: '2026-12-draft',
      purpose,
      method: 'in_app',
    });
  }
  return g;
}

const balance = () => creditBalance(h.platform, admin.schoolId, TODAY);

beforeAll(async () => {
  pinToday(TODAY);
  h = await startHarness();
  [admin, teacher] = (await seedSchool(h.platform, [['admin'], ['teacher']])).members as [
    Auth,
    Auth,
  ];
  [freeAdmin] = (await seedSchool(h.platform, [['admin']])).members as [Auth];
  // Pro for long enough that the worker's own "today" also falls inside it.
  await h.platform.insert(schoolSubscription).values({
    schoolId: admin.schoolId,
    planCode: 'pro_300',
    status: 'active',
    startsOn: '2026-04-01',
    endsOn: '2031-03-31',
    source: 'upgrade',
  });
  const [u] = await h.platform
    .insert(userAccount)
    .values({ mobile: `94${String(Date.now()).slice(-8)}`, displayName: 'Owner' })
    .returning();
  owner = { userId: u!.id };
  await h.platform.insert(platformAdmin).values({ userId: u!.id, role: 'owner' });

  const yearId = (await call(admin, 'POST', '/academic-years', { startYear: 2029 })).json().id;
  const classId = (await call(admin, 'POST', '/classes', { names: ['6'] })).json()[0].id;
  sectionId = (
    await call(admin, 'POST', '/sections', {
      academicYearId: yearId,
      classId,
      name: 'A',
      classTeacherMembershipId: teacher.membershipId,
    })
  ).json().id;
  const base = 9833300000 + Math.floor(Math.random() * 9000) * 10;
  for (const [i, name] of ['Imran', 'Jaya', 'Kiran'].entries()) {
    const r = await call(admin, 'POST', '/students', {
      firstName: name,
      admittedOn: '2029-06-01',
      enrolment: { classId, sectionId },
      guardians: [
        { relation: 'father', name: `${name} father`, mobile: String(base + i * 2 + 1) },
        { relation: 'mother', name: `${name} mother`, mobile: String(base + i * 2 + 2) },
      ],
    });
    expect(r.statusCode).toBe(201);
    kids[name] = r.json().id;
  }
});

afterAll(async () => {
  pinToday(null);
  await h.close();
});

describe('message credits (FR-NOT-07)', () => {
  it('gives a Pro school its monthly bundle once a month, and none to a Free school', async () => {
    await grantMonthlyBundles(h.platform, TODAY);
    await grantMonthlyBundles(h.platform, TODAY);
    expect(await balance()).toEqual({
      bundle: 150,
      bundleEndsOn: '2030-02-28',
      topup: 0,
      total: 150,
    });
    expect((await creditBalance(h.platform, freeAdmin.schoolId, TODAY)).total).toBe(0);
    // Unused bundle credits lapse at month end.
    expect((await creditBalance(h.platform, admin.schoolId, '2030-03-01')).bundle).toBe(0);
  });

  it('lets Attloc give credits, and sells a top-up pack whose credits come on payment', async () => {
    const gift = await call(owner, 'POST', `/platform/schools/${admin.schoolId}/credits/grant`, {
      credits: 20,
      months: 1,
      reason: 'Pilot thank-you',
    });
    expect(gift.statusCode).toBe(201);
    expect(gift.json().expiresOn).toBe('2030-03-11');

    const packs = (await call(admin, 'GET', '/billing/plan')).json().creditPacks;
    const small = packs.find((p: { credits: number }) => p.credits === 500);
    // Only an Admin on Pro can order.
    expect((await call(admin, 'POST', `/billing/credit-packs/${small.id}/order`)).statusCode).toBe(
      201,
    );
    expect(
      (await call(freeAdmin, 'POST', `/billing/credit-packs/${small.id}/order`)).statusCode,
    ).toBe(402);
    const [inv] = await h.platform
      .select()
      .from(invoice)
      .where(and(eq(invoice.schoolId, admin.schoolId), eq(invoice.kind, 'credits')));
    expect(inv!.taxablePaise).toBe(25_000);
    expect(inv!.creditPackId).toBe(small.id);
    expect((await balance()).topup).toBe(20);

    const paid = await call(owner, 'POST', `/platform/invoices/${inv!.id}/payments`, {
      mode: 'upi',
      paidOn: TODAY,
    });
    expect(paid.statusCode).toBe(201);
    expect(await balance()).toMatchObject({ bundle: 150, topup: 520, total: 670 });
    const school = (await call(owner, 'GET', `/platform/schools/${admin.schoolId}`)).json();
    expect(school.credits.total).toBe(670);
  });
});

describe('WhatsApp, SMS and email sending (CHG-05)', () => {
  it('sends only to parents who agreed, takes one credit each, and logs the rest as skipped', async () => {
    const before = (await balance()).total;
    await agree(kids.Imran!, ['whatsapp']);
    const r = await call(admin, 'POST', '/notices', {
      title: 'Sports day',
      body: 'Sports day is on Friday.\nWear house colours.',
      audience: 'students',
      audienceIds: [kids.Imran],
      whatsapp: true,
    });
    expect(r.statusCode).toBe(201);
    const copies = () =>
      h.platform
        .select()
        .from(message)
        .where(and(eq(message.noticeId, r.json().id), eq(message.channel, 'whatsapp')));
    expect(await copies()).toHaveLength(2);

    sent.length = 0;
    await sendQueuedPaid(h.platform, providers, { today: TODAY });
    const rows = await copies();
    expect(rows.map((m) => m.status).sort()).toEqual(['sent', 'skipped']);
    expect(rows.find((m) => m.status === 'skipped')!.error).toBe('opted_out');
    expect(rows.find((m) => m.status === 'sent')!.credits).toBe(1);
    expect((await balance()).total).toBe(before - 1);
    // Template values carry no new lines (a WhatsApp rule).
    expect(sent.some((m) => m.includes('[attloc_notice]') && m.includes(' · Wear'))).toBe(true);
    // Last value: where parents can reach the school (the shared number takes no replies).
    expect(sent.find((m) => m.includes('[attloc_notice]'))).toMatch(
      / \| (the school office|[+\d][\d ]+)$/,
    );

    const report = (await call(admin, 'GET', `/notices/${r.json().id}/report`)).json().people;
    expect(report.filter((p: { channel: string }) => p.channel === 'whatsapp')).toHaveLength(2);
  });

  it('refuses WhatsApp for teachers on urgent, Free schools and when credits run short', async () => {
    const base = {
      title: 'Bus late',
      body: 'The bus is 30 minutes late today.',
      audience: 'sections',
      audienceIds: [sectionId],
    };
    expect((await call(teacher, 'POST', '/notices', { ...base, urgent: true })).statusCode).toBe(
      403,
    );
    const preview = (
      await call(admin, 'POST', '/notices/preview', { ...base, whatsapp: true })
    ).json();
    expect(preview).toMatchObject({ pro: true, parents: 6, whatsappCredits: 6 });

    // Spend all but 2 credits, then a 6-parent WhatsApp notice is refused.
    const left = (await balance()).total;
    await h.platform.transaction(async (tx) => {
      const { useCredits } = await import('@attloc/db');
      const [m] = await tx
        .insert(message)
        .values({ schoolId: admin.schoolId, purpose: 'notice', title: 'x', body: 'x' })
        .returning();
      expect(await useCredits(tx, admin.schoolId, left - 2, TODAY, m!.id)).toBe(true);
    });
    const short = await call(admin, 'POST', '/notices', { ...base, whatsapp: true });
    expect(short.statusCode).toBe(402);
    expect(short.json().error).toBe('no_credits');
  });

  it('skips paid messages for a Free school and when credits ran out by send time', async () => {
    const [m] = await h.platform
      .insert(message)
      .values({
        schoolId: freeAdmin.schoolId,
        userId: freeAdmin.userId,
        channel: 'whatsapp',
        purpose: 'notice',
        title: 'Hi',
        body: 'Hi',
      })
      .returning();
    const g = (await parentsOf(kids.Imran!))[0]!;
    const make = () =>
      h.platform
        .insert(message)
        .values({
          schoolId: admin.schoolId,
          userId: g.userId,
          guardianId: g.id,
          studentId: kids.Imran,
          channel: 'whatsapp',
          purpose: 'notice',
          title: 'Hi',
          body: 'Hi',
        })
        .returning()
        .then((x) => x[0]!);
    const [a, b, c] = [await make(), await make(), await make()];
    await sendQueuedPaid(h.platform, providers, { today: TODAY });
    const status = async (id: string) =>
      (await h.platform.select().from(message).where(eq(message.id, id)))[0]!;
    expect((await status(m!.id)).error).toBe('not_pro');
    const got = await Promise.all([a, b, c].map((x) => status(x.id)));
    expect(got.map((x) => x.status)).toEqual(['sent', 'sent', 'skipped']);
    expect(got[2]!.error).toBe('no_credits');
    expect((await balance()).total).toBe(0);
  });

  it('gives the credit back when the provider refuses a message', async () => {
    await call(owner, 'POST', `/platform/schools/${admin.schoolId}/credits/grant`, {
      credits: 5,
      reason: 'Test credits',
    });
    const g = (await parentsOf(kids.Imran!))[0]!;
    const [m] = await h.platform
      .insert(message)
      .values({
        schoolId: admin.schoolId,
        userId: g.userId,
        guardianId: g.id,
        studentId: kids.Imran,
        channel: 'whatsapp',
        purpose: 'notice',
        title: 'Hi',
        body: 'Hi',
      })
      .returning();
    const refusing: MessageProviders = {
      ...providers,
      whatsapp: {
        name: 'meta',
        send: async () => ({ ok: false, error: 'invalid number', permanent: true }),
      },
    };
    await sendQueuedPaid(h.platform, refusing, { today: TODAY });
    const [after] = await h.platform.select().from(message).where(eq(message.id, m!.id));
    expect(after).toMatchObject({ status: 'failed', error: 'invalid number', credits: 0 });
    expect((await balance()).total).toBe(5);
    const entries = await h.platform
      .select()
      .from(creditEntry)
      .where(eq(creditEntry.messageId, m!.id));
    expect(entries.map((e) => e.credits).sort()).toEqual([-1, 1]);
  });
});

describe('app first, then WhatsApp (CHG-03 fallback)', () => {
  it('sends a WhatsApp copy of an unseen absence alert once, only when the school turned it on', async () => {
    const g = await agree(kids.Jaya!, ['whatsapp']);
    const alert = await h.platform
      .insert(message)
      .values({
        schoolId: admin.schoolId,
        userId: g.userId,
        guardianId: g.id,
        studentId: kids.Jaya,
        purpose: 'alert',
        title: 'Jaya is absent today',
        body: 'Jaya was marked absent today.',
        link: `/children/${kids.Jaya}/attendance?date=${TODAY}`,
        status: 'no_app',
      })
      .returning()
      .then((x) => x[0]!);
    // A concern alert (also 'alert') never leaves the app.
    await h.platform.insert(message).values({
      schoolId: admin.schoolId,
      userId: g.userId,
      guardianId: g.id,
      studentId: kids.Jaya,
      purpose: 'alert',
      title: 'Reply to your concern',
      body: 'The class teacher replied.',
      link: '/concerns/x',
      status: 'no_app',
    });
    const copies = () => h.platform.select().from(message).where(eq(message.fallbackOf, alert.id));

    await queueFallbacks(h.platform);
    expect(await copies()).toHaveLength(0); // setting is off by default

    await h.platform
      .insert(notificationSetting)
      .values({ schoolId: admin.schoolId, absenceEscalateWhatsapp: true });
    await queueFallbacks(h.platform);
    await queueFallbacks(h.platform);
    const c = await copies();
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ channel: 'whatsapp', purpose: 'alert', status: 'queued' });
    const all = await h.platform
      .select()
      .from(message)
      .where(and(eq(message.studentId, kids.Jaya!), eq(message.channel, 'whatsapp')));
    expect(all).toHaveLength(1);
  });

  it('sends urgent notices by SMS to parents who chose SMS but not WhatsApp, after 10 minutes', async () => {
    const g = await agree(kids.Kiran!, ['sms']);
    const r = await call(admin, 'POST', '/notices', {
      title: 'School closed',
      body: 'School is closed today because of heavy rain.',
      audience: 'students',
      audienceIds: [kids.Kiran],
      urgent: true,
    });
    expect(r.statusCode).toBe(201);
    const [push] = await h.platform
      .select()
      .from(message)
      .where(and(eq(message.noticeId, r.json().id), eq(message.guardianId, g.id)));
    expect(push).toMatchObject({ purpose: 'urgent', isUrgent: true });
    await h.platform
      .update(message)
      .set({ status: 'sent', sentAt: new Date() })
      .where(eq(message.noticeId, r.json().id));

    const copies = () => h.platform.select().from(message).where(eq(message.fallbackOf, push!.id));
    await queueFallbacks(h.platform); // too soon
    expect(await copies()).toHaveLength(0);
    await queueFallbacks(h.platform, new Date(Date.now() + 11 * 60_000));
    expect((await copies()).map((m) => m.channel)).toEqual(['sms']);
    // The mother agreed to neither, so she gets no copy.
    const all = await h.platform
      .select()
      .from(message)
      .where(and(eq(message.noticeId, r.json().id), eq(message.channel, 'sms')));
    expect(all).toHaveLength(1);
  });
});
