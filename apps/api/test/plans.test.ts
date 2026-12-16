import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, message, schoolSubscription, student } from '@attloc/db';
import type { Auth } from '../src/auth.js';
import { pinToday } from '../src/modules/fees/util.js';
import { as, seedSchool, startHarness, type Harness } from './harness.js';

let h: Harness;
let admin: Auth;
let teacher: Auth;
let classId: string;
let sectionId: string;

const call = (auth: Auth, method: string, url: string, payload?: object) =>
  h.app.inject({
    method: method as 'GET',
    url: `/v1${url}`,
    headers: as(auth),
    ...(payload ? { payload } : {}),
  });

// Tuesday 12 January 2027.
const TODAY = '2027-01-12';
let mobile = 9833300000 + Math.floor(Math.random() * 9000) * 10;
const newStudent = (firstName: string) =>
  call(admin, 'POST', '/students', {
    firstName,
    admittedOn: '2026-06-01',
    enrolment: { classId, sectionId },
    guardians: [{ relation: 'father', name: `${firstName} father`, mobile: String((mobile += 1)) }],
  });

beforeAll(async () => {
  pinToday(TODAY);
  h = await startHarness();
  [admin, teacher] = (await seedSchool(h.platform, [['admin'], ['teacher']])).members as [
    Auth,
    Auth,
  ];
  const yearId = (await call(admin, 'POST', '/academic-years', { startYear: 2026 })).json().id;
  classId = (await call(admin, 'POST', '/classes', { names: ['3'] })).json()[0].id;
  sectionId = (
    await call(admin, 'POST', '/sections', {
      academicYearId: yearId,
      classId,
      name: 'A',
      classTeacherMembershipId: teacher.membershipId,
    })
  ).json().id;
});

afterAll(async () => {
  pinToday(null);
  await h.close();
});

describe('Free plan (FR-BIL-01, 05)', () => {
  it('shows the plan, prices and the launch offer', async () => {
    const res = await call(admin, 'GET', '/billing/plan');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.current).toMatchObject({ code: 'free', status: 'free', studentLimit: 100 });
    expect(body.gstPercent).toBe(0); // no GSTIN set: no GST is added
    expect(body.plans.find((p: { code: string }) => p.code === 'pro_500')).toMatchObject({
      yearlyPricePaise: 1600000,
      monthlyCredits: 250,
    });
    expect(body.offers.map((o: { code: string }) => o.code)).toContain('launch_25');
    expect((await call(teacher, 'GET', '/billing/plan')).statusCode).toBe(403);
  });

  it('stops at 100 students with an upgrade prompt, and counts only current students', async () => {
    // 99 students already on the roll, plus one who has left.
    await h.platform.insert(student).values(
      Array.from({ length: 100 }, (_, i) => ({
        schoolId: admin.schoolId,
        admissionNo: `B${i + 1}`,
        firstName: `Bulk ${i + 1}`,
        status: i === 99 ? ('left' as const) : ('active' as const),
      })),
    );
    expect((await newStudent('Hundredth')).statusCode).toBe(201);
    const over = await newStudent('Over');
    expect(over.statusCode).toBe(402);
    expect(over.json()).toMatchObject({ error: 'plan_limit' });
    expect(over.json().message).toContain('up to 100 students and you have 100');

    const check = await call(admin, 'POST', '/students/import/check', {
      rows: [
        {
          row: 2,
          values: { fullName: 'Imported', className: '3', fatherMobile: String((mobile += 1)) },
        },
      ],
    });
    expect(check.json().limit).toContain('upgrade to Pro');
  });

  it('lifts the cap and turns on automatic alerts on Pro, and drops back when it ends', async () => {
    const [sub] = await h.platform
      .insert(schoolSubscription)
      .values({
        schoolId: admin.schoolId,
        planCode: 'pro_300',
        status: 'active',
        startsOn: '2026-04-01',
        endsOn: '2027-03-31',
        source: 'upgrade',
      })
      .returning();
    const kid = await newStudent('Pro kid');
    expect(kid.statusCode).toBe(201);
    expect((await call(admin, 'GET', '/message-settings')).json().isPro).toBe(true);

    const mark = await call(teacher, 'PUT', `/attendance/sections/${sectionId}`, {
      date: TODAY,
      marks: [{ studentId: kid.json().id, status: 'absent' }],
    });
    expect(mark.statusCode).toBe(200);
    const alerts = () =>
      h.platform
        .select()
        .from(message)
        .where(and(eq(message.studentId, kid.json().id), eq(message.purpose, 'alert')));
    expect(await alerts()).toHaveLength(1);

    // Expired: Free again, nothing deleted, no more automatic alerts or new students.
    await h.platform
      .update(schoolSubscription)
      .set({ endsOn: '2027-01-11' })
      .where(eq(schoolSubscription.id, sub!.id));
    expect((await call(admin, 'GET', '/billing/plan')).json()).toMatchObject({
      current: { code: 'free' },
      students: 101,
    });
    expect((await newStudent('After expiry')).statusCode).toBe(402);
    expect((await call(admin, 'GET', '/message-settings')).json().isPro).toBe(false);
  });
});
