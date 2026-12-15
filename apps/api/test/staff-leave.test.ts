import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { staffMember } from '@attloc/db';
import type { Auth } from '../src/auth.js';
import { pinToday } from '../src/modules/fees/util.js';
import { as, seedSchool, startHarness, type Harness } from './harness.js';

let h: Harness;
let admin: Auth;
let admin2: Auth;
let teacher: Auth;
let cover: Auth;
let accountant: Auth;
let sectionId: string;
const staff: Record<string, string> = {};
const types: Record<string, string> = {};

const call = (auth: Auth, method: string, url: string, payload?: object) =>
  h.app.inject({
    method: method as 'GET',
    url: `/v1${url}`,
    headers: as(auth),
    ...(payload ? { payload } : {}),
  });

// Tuesday 12 January 2027; the leave year runs from 1 April 2026.
const TODAY = '2027-01-12';

async function addStaff(auth: Auth | null, name: string, schoolId: string) {
  const [s] = await h.platform
    .insert(staffMember)
    .values({ schoolId, name, membershipId: auth?.membershipId ?? null, userId: auth?.userId })
    .returning();
  return s!.id;
}

const balance = async (auth: Auth, staffId: string, code: string) =>
  (await call(auth, 'GET', `/leave-balances?staffMemberId=${staffId}`))
    .json()
    .balances.find((b: { code: string }) => b.code === code);

beforeAll(async () => {
  pinToday(TODAY);
  h = await startHarness();
  [admin, admin2, teacher, cover, accountant] = (
    await seedSchool(h.platform, [['admin'], ['admin'], ['teacher'], ['teacher'], ['accountant']])
  ).members as [Auth, Auth, Auth, Auth, Auth];
  for (const [n, a] of [
    ['admin', admin],
    ['admin2', admin2],
    ['teacher', teacher],
    ['cover', cover],
    ['accountant', accountant],
  ] as const) {
    staff[n] = await addStaff(a, n, admin.schoolId);
  }
  staff.driver = await addStaff(null, 'Driver Ramu', admin.schoolId);
  const year = (await call(admin, 'POST', '/academic-years', { startYear: 2026 })).json();
  const classId = (await call(admin, 'POST', '/classes', { names: ['6'] })).json()[0].id;
  sectionId = (
    await call(admin, 'POST', '/sections', {
      academicYearId: year.id,
      classId,
      name: 'A',
      classTeacherMembershipId: teacher.membershipId,
    })
  ).json().id;
  await call(admin, 'POST', '/holidays', {
    academicYearId: year.id,
    name: 'Staff training day off',
    fromDate: '2027-01-15',
    toDate: '2027-01-15',
    audience: 'everyone',
  });
  await call(admin, 'POST', '/students', {
    firstName: 'Ravi',
    admittedOn: '2026-06-01',
    enrolment: { classId, sectionId },
    guardians: [{ relation: 'father', name: 'Father', mobile: '9877700011' }],
  });
});

afterAll(async () => {
  pinToday(null);
  await h.close();
});

describe('staff leave (FR-ATT-08)', () => {
  let teacherLeave: string;

  it('gives each school default leave types on first use', async () => {
    const res = (await call(teacher, 'GET', '/leave-types')).json();
    expect(res.leaveYearStartMonth).toBe(4);
    for (const t of res.types) types[t.code] = t.id;
    expect(Object.keys(types)).toEqual(['CL', 'SL', 'LOP']);
    expect((await balance(teacher, staff.teacher!, 'CL')).remaining).toBe(12);
  });

  it('counts only working days and waits for an Admin', async () => {
    const res = await call(teacher, 'POST', '/staff-leave', {
      leaveTypeId: types.CL,
      fromDate: '2027-01-13',
      toDate: '2027-01-17', // Wed to Sun: Fri is a holiday, Sat (3rd) works, Sun off
      reason: 'Going home for Sankranti',
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ status: 'waiting', days: 3, staffName: 'teacher' });
    teacherLeave = res.json().id;

    const list = (await call(admin, 'GET', '/staff-leave?status=waiting')).json().requests;
    expect(list[0].classTeacherOf).toEqual([expect.objectContaining({ id: sectionId })]);
    expect((await call(cover, 'GET', '/staff-leave')).json().requests).toEqual([]);
    expect(
      (
        await call(teacher, 'POST', '/staff-leave', {
          leaveTypeId: types.CL,
          staffMemberId: staff.cover,
          fromDate: '2027-01-20',
          reason: 'For someone else',
        })
      ).statusCode,
    ).toBe(403);
  });

  it('lets an Admin approve with a cover teacher, and takes days from the balance', async () => {
    expect(
      (await call(teacher, 'POST', `/staff-leave/${teacherLeave}/decide`, { approve: true }))
        .statusCode,
    ).toBe(403);
    const res = await call(admin, 'POST', `/staff-leave/${teacherLeave}/decide`, {
      approve: true,
      covers: [{ sectionId, coverMembershipId: cover.membershipId }],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'approved', lossOfPayDays: 0 });
    expect(res.json().covers).toEqual([
      expect.objectContaining({ className: '6', sectionName: 'A' }),
    ]);
    expect(await balance(teacher, staff.teacher!, 'CL')).toMatchObject({ used: 3, remaining: 9 });
  });

  it('lets the cover teacher mark the section on those days only', async () => {
    expect((await call(cover, 'GET', '/attendance/sections')).json().sections).toEqual([]);
    pinToday('2027-01-13');
    try {
      const list = (await call(cover, 'GET', '/attendance/sections')).json().sections;
      expect(list).toEqual([expect.objectContaining({ id: sectionId })]);
      const day = (await call(cover, 'GET', `/attendance/sections/${sectionId}`)).json();
      expect(day.canMark).toBe(true);
      const saved = await call(cover, 'PUT', `/attendance/sections/${sectionId}`, {
        date: '2027-01-13',
        marks: [],
      });
      expect(saved.statusCode).toBe(200);
      expect(saved.json().day).toMatchObject({ markedAs: 'cover' });
    } finally {
      pinToday(TODAY);
    }
  });

  it('turns days over the balance into loss of pay', async () => {
    await call(admin, 'POST', '/leave-balances/adjust', {
      staffMemberId: staff.teacher,
      leaveTypeId: types.CL,
      days: -8,
      reason: 'Leave taken before Attloc',
    });
    expect((await balance(admin, staff.teacher!, 'CL')).remaining).toBe(1);
    const r = (
      await call(teacher, 'POST', '/staff-leave', {
        leaveTypeId: types.CL,
        fromDate: '2027-01-19',
        toDate: '2027-01-20',
        reason: 'Wedding',
      })
    ).json();
    const d = (await call(admin2, 'POST', `/staff-leave/${r.id}/decide`, { approve: true })).json();
    expect(d).toMatchObject({ days: 2, lossOfPayDays: 1 });
    expect(await balance(admin, staff.teacher!, 'CL')).toMatchObject({
      remaining: 0,
      lossOfPay: 1,
    });
    // Rejecting needs a reason.
    const r2 = (
      await call(teacher, 'POST', '/staff-leave', {
        leaveTypeId: types.SL,
        fromDate: '2027-01-21',
        dayPart: 'first_half',
        reason: 'Doctor',
      })
    ).json();
    expect(r2.days).toBe(0.5);
    expect(
      (await call(admin, 'POST', `/staff-leave/${r2.id}/decide`, { approve: false })).statusCode,
    ).toBe(400);
  });

  it('never lets an Admin approve their own leave', async () => {
    const own = (
      await call(admin, 'POST', '/staff-leave', {
        leaveTypeId: types.CL,
        fromDate: '2027-01-25',
        reason: 'Personal work',
      })
    ).json();
    expect(own.status).toBe('waiting');
    expect(
      (await call(admin, 'POST', `/staff-leave/${own.id}/decide`, { approve: true })).statusCode,
    ).toBe(403);
    expect(
      (await call(admin2, 'POST', `/staff-leave/${own.id}/decide`, { approve: true })).json()
        .status,
    ).toBe('approved');
  });

  it('records leave an Admin enters for staff who do not sign in', async () => {
    const r = await call(admin, 'POST', '/staff-leave', {
      leaveTypeId: types.LOP,
      staffMemberId: staff.driver,
      fromDate: '2027-01-12',
      reason: 'Did not come',
    });
    expect(r.json()).toMatchObject({ status: 'approved', days: 1, lossOfPayDays: 1 });
  });

  it('gives the days back and removes the cover when an Admin cancels', async () => {
    const res = await call(admin, 'POST', `/staff-leave/${teacherLeave}/cancel`);
    expect(res.json()).toMatchObject({ status: 'cancelled', covers: [] });
    expect((await balance(admin, staff.teacher!, 'CL')).remaining).toBe(3);
  });

  it("shows who's away in a month to all staff", async () => {
    const away = (await call(cover, 'GET', '/staff-leave/away?month=2027-01')).json().away;
    expect(away.map((a: { staffName: string }) => a.staffName).sort()).toEqual([
      'Driver Ramu',
      'admin',
      'teacher',
    ]);
  });

  it("records a lone Admin's own leave at once", async () => {
    const [solo] = (await seedSchool(h.platform, [['admin']])).members as [Auth];
    await addStaff(solo, 'Solo', solo.schoolId);
    const t = (await call(solo, 'GET', '/leave-types')).json().types[0];
    const r = await call(solo, 'POST', '/staff-leave', {
      leaveTypeId: t.id,
      fromDate: '2027-01-13',
      reason: 'Bank work',
    });
    expect(r.json()).toMatchObject({ status: 'recorded', days: 1 });
  });
});
