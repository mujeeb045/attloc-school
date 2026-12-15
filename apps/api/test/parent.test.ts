import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, consentRecord, eq, guardian, schoolMembership } from '@attloc/db';
import type { Auth } from '../src/auth.js';
import { pinToday } from '../src/modules/fees/util.js';
import { as, seedSchool, startHarness, type Harness } from './harness.js';

let h: Harness;
let admin: Auth;
let teacher: Auth;
let mother: Auth;
let sectionId: string;
const kids: Record<string, string> = {};

const call = (auth: Auth, method: string, url: string, payload?: object) =>
  h.app.inject({
    method: method as 'GET',
    url: `/v1${url}`,
    headers: as(auth),
    ...(payload ? { payload } : {}),
  });

// Tuesday 12 January 2027.
const TODAY = '2027-01-12';

beforeAll(async () => {
  pinToday(TODAY);
  h = await startHarness();
  [admin, teacher] = (await seedSchool(h.platform, [['admin'], ['teacher']])).members as [
    Auth,
    Auth,
  ];
  const year = (await call(admin, 'POST', '/academic-years', { startYear: 2026 })).json();
  const classId = (await call(admin, 'POST', '/classes', { names: ['2'] })).json()[0].id;
  sectionId = (
    await call(admin, 'POST', '/sections', {
      academicYearId: year.id,
      classId,
      name: 'A',
      classTeacherMembershipId: teacher.membershipId,
    })
  ).json().id;
  const base = 9877700000 + Math.floor(Math.random() * 9000) * 10;
  // Siblings share their mother's number; Ravi is someone else's child.
  for (const [name, mobile] of [
    ['Noor', base + 1],
    ['Zara', base + 1],
    ['Ravi', base + 2],
  ] as const) {
    kids[name] = (
      await call(admin, 'POST', '/students', {
        firstName: name,
        admittedOn: '2026-06-01',
        enrolment: { classId, sectionId },
        guardians: [{ relation: 'mother', name: `Mother ${mobile}`, mobile: String(mobile) }],
      })
    ).json().id;
  }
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
    .where(and(eq(guardian.schoolId, admin.schoolId), eq(guardian.mobile, String(base + 1))));
  mother = {
    userId: g!.userId!,
    schoolId: admin.schoolId,
    membershipId: g!.membershipId,
    roles: ['parent'],
  };

  // Monday 11th: Noor absent. Tuesday 12th: Noor late. Earlier days were not marked.
  for (const [date, status] of [
    ['2027-01-11', 'absent'],
    ['2027-01-12', 'late'],
  ] as const) {
    pinToday(date);
    await call(teacher, 'PUT', `/attendance/sections/${sectionId}`, {
      date,
      marks: [{ studentId: kids.Noor, status }],
    });
  }
  pinToday(TODAY);
});

afterAll(async () => {
  pinToday(null);
  await h.close();
});

describe('parental consent (CR-01, CR-02)', () => {
  it('asks the parent to agree before showing any child', async () => {
    const blocked = await call(mother, 'GET', '/parent/children');
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error).toBe('consent_needed');
    expect((await call(mother, 'GET', `/parent/children/${kids.Noor}/fees`)).statusCode).toBe(403);

    const c = (await call(mother, 'GET', '/parent/consent')).json();
    expect(c.needed).toBe(true);
    expect(c.notice.version).toBe('2026-12-draft');
    expect(c.children.map((k: { name: string }) => k.name)).toEqual(['Noor', 'Zara']);

    const stale = await call(mother, 'POST', '/parent/consent', {
      noticeVersion: 'old',
      whatsapp: true,
      sms: true,
    });
    expect(stale.statusCode).toBe(400);
    const ok = await call(mother, 'POST', '/parent/consent', {
      noticeVersion: c.notice.version,
      whatsapp: true,
      sms: false,
    });
    expect(ok.json()).toEqual({ agreed: true });
    const after = (await call(mother, 'GET', '/parent/consent')).json();
    expect(after).toMatchObject({ needed: false, whatsapp: true, sms: false });
    const rows = await h.platform
      .select()
      .from(consentRecord)
      .where(eq(consentRecord.userId, mother.userId));
    expect(rows).toHaveLength(4); // core + WhatsApp for each of two children
  });

  it('lets the parent turn WhatsApp off and SMS on, keeping the record', async () => {
    const res = await call(mother, 'PUT', '/parent/consent/choices', {
      whatsapp: false,
      sms: true,
    });
    expect(res.json()).toEqual({ whatsapp: false, sms: true });
    expect((await call(mother, 'GET', '/parent/consent')).json()).toMatchObject({
      whatsapp: false,
      sms: true,
    });
    const wa = await h.platform
      .select()
      .from(consentRecord)
      .where(and(eq(consentRecord.userId, mother.userId), eq(consentRecord.purpose, 'whatsapp')));
    expect(wa.every((r) => r.withdrawnAt !== null)).toBe(true);
    expect((await call(teacher, 'GET', '/parent/consent')).statusCode).toBe(403);
  });
});

describe('parent screens (FR-DSH-02, FR-ATT-04)', () => {
  it('shows a parent both of their children, and no one else', async () => {
    const res = await call(mother, 'GET', '/parent/children');
    expect(res.statusCode).toBe(200);
    const list = res.json();
    expect(list.map((k: { firstName: string }) => k.firstName)).toEqual(['Noor', 'Zara']);
    expect(list[0]).toMatchObject({
      className: '2',
      sectionName: 'A',
      attendance: { month: '2027-01', workingDays: 2, present: 1, percent: 50 },
      nextDue: null,
    });
    expect(list[1].attendance).toMatchObject({ workingDays: 2, present: 2, percent: 100 });
    expect((await call(teacher, 'GET', '/parent/children')).statusCode).toBe(403);
  });

  it('shows the attendance calendar for a month', async () => {
    const res = await call(mother, 'GET', `/parent/children/${kids.Noor}/attendance?month=2027-01`);
    const days = res.json().days as { date: string; status: string; note: string | null }[];
    const on = (d: string) => days.find((x) => x.date === d)?.status;
    expect(on('2027-01-03')).toBe('off'); // Sunday
    expect(on('2027-01-08')).toBe('not_marked');
    expect(on('2027-01-11')).toBe('absent');
    expect(on('2027-01-12')).toBe('late');
    expect(days.some((d) => d.date > TODAY)).toBe(false);
  });

  it("refuses another family's child", async () => {
    for (const url of [
      `/parent/children/${kids.Ravi}/attendance`,
      `/parent/children/${kids.Ravi}/fees`,
    ]) {
      expect((await call(mother, 'GET', url)).statusCode).toBe(404);
    }
    const fees = await call(mother, 'GET', `/parent/children/${kids.Zara}/fees`);
    expect(fees.statusCode).toBe(200);
    expect(fees.json()).toMatchObject({ balancePaise: 0, dues: [] });
  });
});
