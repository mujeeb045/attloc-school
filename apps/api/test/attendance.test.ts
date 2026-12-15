import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attendanceChange, eq, sql } from '@attloc/db';
import type { Auth } from '../src/auth.js';
import { pinToday } from '../src/modules/fees/util.js';
import { as, seedSchool, startHarness, type Harness } from './harness.js';

let h: Harness;
let admin: Auth;
let classTeacher: Auth;
let otherTeacher: Auth;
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
  [admin, classTeacher, otherTeacher] = (
    await seedSchool(h.platform, [['admin'], ['teacher'], ['teacher']])
  ).members as [Auth, Auth, Auth];
  const year = (await call(admin, 'POST', '/academic-years', { startYear: 2026 })).json();
  await call(admin, 'PATCH', `/academic-years/${year.id}`, { saturdayRule: '2nd_4th_off' });
  const classId = (await call(admin, 'POST', '/classes', { names: ['5'] })).json()[0].id;
  sectionId = (
    await call(admin, 'POST', '/sections', {
      academicYearId: year.id,
      classId,
      name: 'A',
      classTeacherMembershipId: classTeacher.membershipId,
    })
  ).json().id;
  await call(admin, 'POST', '/holidays', {
    academicYearId: year.id,
    name: 'Sankranti',
    fromDate: '2027-01-14',
    toDate: '2027-01-15',
    audience: 'students',
  });
  let mobile = 9844400000;
  for (const name of ['Asha', 'Bilal', 'Chitra', 'Dev']) {
    mobile += 1;
    kids[name] = (
      await call(admin, 'POST', '/students', {
        firstName: name,
        admittedOn: '2026-06-01',
        enrolment: { classId, sectionId },
        guardians: [{ relation: 'father', name: 'Parent', mobile: String(mobile) }],
      })
    ).json().id;
  }
});

afterAll(async () => {
  pinToday(null);
  await h.close();
});

describe('marking attendance (FR-ATT-01)', () => {
  it('shows the class teacher their section with everyone present by default', async () => {
    const list = (await call(classTeacher, 'GET', '/attendance/sections')).json();
    expect(list.sections).toEqual([
      expect.objectContaining({ className: '5', name: 'A', dayStatus: null, students: 4 }),
    ]);
    expect((await call(otherTeacher, 'GET', '/attendance/sections')).json().sections).toEqual([]);
    const day = (await call(classTeacher, 'GET', `/attendance/sections/${sectionId}`)).json();
    expect(day).toMatchObject({ schoolDay: true, canMark: true, day: null });
    expect(day.students.map((s: { status: string }) => s.status)).toEqual([
      'present',
      'present',
      'present',
      'present',
    ]);
    expect((await call(otherTeacher, 'GET', `/attendance/sections/${sectionId}`)).statusCode).toBe(
      403,
    );
  });

  it('stores only who is not present, with counts', async () => {
    const res = await call(classTeacher, 'PUT', `/attendance/sections/${sectionId}`, {
      date: TODAY,
      marks: [
        { studentId: kids.Bilal, status: 'absent' },
        { studentId: kids.Chitra, status: 'late' },
        { studentId: kids.Dev, status: 'half_day_leave', dayPart: 'second_half' },
      ],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().day).toMatchObject({ status: 'submitted', markedAs: 'class_teacher' });
    const list = (await call(admin, 'GET', '/attendance/sections')).json();
    expect(list.sections[0]).toMatchObject({
      dayStatus: 'submitted',
      absent: 1,
      late: 1,
      leave: 1,
      present: 2,
    });
    const daily = (await call(admin, 'GET', '/attendance/daily')).json();
    expect(daily).toMatchObject({ sectionsMarked: 1, present: 2, absent: 1 });
  });

  it('lets the class teacher fix it on the same day, logged as a change', async () => {
    const res = await call(classTeacher, 'PUT', `/attendance/sections/${sectionId}`, {
      date: TODAY,
      marks: [
        { studentId: kids.Chitra, status: 'late' },
        { studentId: kids.Dev, status: 'half_day_leave', dayPart: 'second_half' },
      ],
    });
    expect(res.json().students.find((s: { id: string }) => s.id === kids.Bilal).status).toBe(
      'present',
    );
    const changes = await h.platform
      .select()
      .from(attendanceChange)
      .where(eq(attendanceChange.personId, kids.Bilal!));
    expect(changes).toEqual([
      expect.objectContaining({ oldStatus: 'absent', newStatus: 'present' }),
    ]);
  });

  it('refuses the class teacher on another day, holidays, Sundays, off Saturdays and the future', async () => {
    const put = (auth: Auth, date: string) =>
      call(auth, 'PUT', `/attendance/sections/${sectionId}`, { date, marks: [] });
    expect((await put(classTeacher, '2027-01-11')).statusCode).toBe(403);
    expect((await put(admin, '2027-01-10')).json().message).toContain('Sunday');
    expect((await put(admin, '2027-01-09')).json().message).toContain('Saturday');
    pinToday('2027-01-14');
    expect((await put(admin, '2027-01-14')).json().message).toContain('Sankranti');
    pinToday(TODAY);
    expect((await put(admin, '2027-01-13')).statusCode).toBe(400);
  });

  it('lets an Admin mark an earlier day, and needs a reason to correct a submitted one (FR-ATT-02)', async () => {
    const first = await call(admin, 'PUT', `/attendance/sections/${sectionId}`, {
      date: '2027-01-11',
      marks: [{ studentId: kids.Asha, status: 'absent' }],
    });
    expect(first.json().day.markedAs).toBe('office');
    const noReason = await call(admin, 'PUT', `/attendance/sections/${sectionId}`, {
      date: '2027-01-11',
      marks: [],
    });
    expect(noReason.statusCode).toBe(400);
    const fixed = await call(admin, 'PUT', `/attendance/sections/${sectionId}`, {
      date: '2027-01-11',
      marks: [],
      reason: 'Parent showed she was at a school event',
    });
    expect(fixed.statusCode).toBe(200);
    const [c] = await h.platform
      .select()
      .from(attendanceChange)
      .where(sql`${attendanceChange.reason} like 'Parent showed%'`);
    expect(c).toMatchObject({ oldStatus: 'absent', newStatus: 'present', changedBy: admin.userId });
  });
});

describe('monthly register (FR-ATT-03)', () => {
  it('shows a code per day and the percentage, late counting as present', async () => {
    await call(admin, 'PUT', `/attendance/sections/${sectionId}`, {
      date: '2027-01-04',
      marks: [{ studentId: kids.Asha, status: 'leave' }],
    });
    const r = (
      await call(classTeacher, 'GET', `/attendance/register?sectionId=${sectionId}&month=2027-01`)
    ).json();
    expect(r.days.find((d: { date: string }) => d.date === '2027-01-10').offReason).toBe('Sunday');
    expect(r.days.find((d: { date: string }) => d.date === '2027-01-20').offReason).toBe('future');
    const asha = r.students.find((s: { id: string }) => s.id === kids.Asha);
    // Marked days: 4th (leave), 11th (present after correction), 12th (present).
    expect(asha).toMatchObject({ workingDays: 3, present: 2, percent: 66.7 });
    expect(asha.codes['2027-01-04']).toBe('Lv');
    const chitra = r.students.find((s: { id: string }) => s.id === kids.Chitra);
    expect(chitra).toMatchObject({ percent: 100 });
    expect(chitra.codes[TODAY]).toBe('L');
    const dev = r.students.find((s: { id: string }) => s.id === kids.Dev);
    expect(dev.percent).toBe(83.3);
    expect(
      (await call(otherTeacher, 'GET', `/attendance/register?sectionId=${sectionId}&month=2027-01`))
        .statusCode,
    ).toBe(403);
  });
});
