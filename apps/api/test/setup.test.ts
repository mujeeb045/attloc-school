import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLog, eq } from '@attloc/db';
import type { Auth } from '../src/auth.js';
import { as, seedSchool, startHarness, type Harness } from './harness.js';

let h: Harness;
let admin: Auth;
let teacher: Auth;
let accountant: Auth;
let otherAdmin: Auth;

beforeAll(async () => {
  h = await startHarness();
  const a = await seedSchool(h.platform, [['admin'], ['teacher'], ['accountant']]);
  [admin, teacher, accountant] = a.members as [Auth, Auth, Auth];
  const b = await seedSchool(h.platform, [['admin']]);
  otherAdmin = b.members[0]!;
});

afterAll(async () => {
  await h.close();
});

const call = (auth: Auth | null, method: string, url: string, payload?: unknown) =>
  h.app.inject({
    method: method as 'GET',
    url: `/v1${url}`,
    headers: auth ? as(auth) : {},
    ...(payload === undefined ? {} : { payload: payload as object }),
  });

describe('access rules', () => {
  it('needs sign-in', async () => {
    expect((await call(null, 'GET', '/school')).statusCode).toBe(401);
  });

  it('lets staff read setup but only Admins change it', async () => {
    expect((await call(teacher, 'GET', '/classes')).statusCode).toBe(200);
    expect((await call(accountant, 'GET', '/classes')).statusCode).toBe(200);
    expect((await call(teacher, 'POST', '/classes', { names: ['1'] })).statusCode).toBe(403);
    expect((await call(accountant, 'PATCH', '/school', { name: 'X School' })).statusCode).toBe(403);
  });
});

describe('school profile (FR-SET-01)', () => {
  it('reads and updates only the caller’s school, with an audit row', async () => {
    const res = await call(admin, 'PATCH', '/school', {
      name: 'Al Fatima School',
      board: 'state',
      boardName: 'Telangana State Board',
      pincode: '500005',
      classLabel: 'class',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: admin.schoolId, name: 'Al Fatima School' });

    const other = await call(otherAdmin, 'GET', '/school');
    expect(other.json().id).toBe(otherAdmin.schoolId);

    const rows = await h.platform
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, admin.schoolId));
    expect(rows.some((r) => r.action === 'update' && r.actorUserId === admin.userId)).toBe(true);
  });

  it('explains bad input', async () => {
    const res = await call(admin, 'PATCH', '/school', { pincode: '12' });
    expect(res.statusCode).toBe(400);
    expect(res.json().issues[0]).toMatchObject({
      path: 'pincode',
      message: 'PIN code has 6 digits',
    });
  });
});

describe('academic years (FR-SET-02)', () => {
  let yearId: string;

  it('creates April to March by default and makes the first year current', async () => {
    const res = await call(admin, 'POST', '/academic-years', { startYear: 2027 });
    expect(res.statusCode).toBe(201);
    const y = res.json();
    expect(y).toMatchObject({
      label: '2027-28',
      startsOn: '2027-04-01',
      endsOn: '2028-03-31',
      isCurrent: true,
      status: 'current',
    });
    yearId = y.id;
  });

  it('keeps the next year planned until roll-over', async () => {
    const res = await call(admin, 'POST', '/academic-years', {
      startYear: 2028,
      startsOn: '2028-06-01',
      endsOn: '2029-04-30',
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ label: '2028-29', isCurrent: false, status: 'planned' });
  });

  it('refuses a duplicate year', async () => {
    const res = await call(admin, 'POST', '/academic-years', { startYear: 2027 });
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toBe('That academic year already exists.');
  });

  it('edits dates and timings but not into a backwards year', async () => {
    const ok = await call(admin, 'PATCH', `/academic-years/${yearId}`, {
      saturdayRule: '2nd_4th_off',
      schoolStartTime: '08:30',
      lateAfterMinutes: 15,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ saturdayRule: '2nd_4th_off', schoolStartTime: '08:30:00' });

    const bad = await call(admin, 'PATCH', `/academic-years/${yearId}`, { endsOn: '2027-03-01' });
    expect(bad.statusCode).toBe(400);
  });

  it("does not show or change another school's year", async () => {
    const list = await call(otherAdmin, 'GET', '/academic-years');
    expect(list.json()).toEqual([]);
    const res = await call(otherAdmin, 'PATCH', `/academic-years/${yearId}`, {
      lateAfterMinutes: 5,
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('classes, sections and subjects (FR-SET-03, 04)', () => {
  let yearId: string;
  let class1: string;
  let sectionA: string;

  beforeAll(async () => {
    const years = (await call(admin, 'GET', '/academic-years')).json();
    yearId = years.find((y: { label: string }) => y.label === '2027-28').id;
  });

  it('adds classes in order', async () => {
    const res = await call(admin, 'POST', '/classes', {
      names: ['Nursery', 'LKG', 'UKG', '1', '2'],
    });
    expect(res.statusCode).toBe(201);
    const list = (await call(teacher, 'GET', '/classes')).json();
    expect(list.map((c: { name: string }) => c.name)).toEqual(['Nursery', 'LKG', 'UKG', '1', '2']);
    class1 = list[3].id;

    const more = await call(admin, 'POST', '/classes', { names: ['3'] });
    expect(more.json()[0].sortOrder).toBeGreaterThan(list[4].sortOrder);
  });

  it('refuses a repeated class name', async () => {
    expect((await call(admin, 'POST', '/classes', { names: ['4', '4'] })).statusCode).toBe(400);
    expect((await call(admin, 'POST', '/classes', { names: ['1'] })).statusCode).toBe(409);
  });

  it('creates a section with a class teacher', async () => {
    const res = await call(admin, 'POST', '/sections', {
      academicYearId: yearId,
      classId: class1,
      name: 'A',
      classTeacherMembershipId: teacher.membershipId,
      capacity: 40,
    });
    expect(res.statusCode).toBe(201);
    sectionA = res.json().id;

    const list = (await call(teacher, 'GET', `/sections?academicYearId=${yearId}`)).json();
    expect(list).toEqual([
      expect.objectContaining({ id: sectionA, className: '1', name: 'A', capacity: 40 }),
    ]);
  });

  it('only accepts a teacher of this school as class teacher', async () => {
    const notTeacher = await call(admin, 'PATCH', `/sections/${sectionA}`, {
      classTeacherMembershipId: accountant.membershipId,
    });
    expect(notTeacher.statusCode).toBe(400);
    const otherSchool = await call(admin, 'PATCH', `/sections/${sectionA}`, {
      classTeacherMembershipId: otherAdmin.membershipId,
    });
    expect(otherSchool.statusCode).toBe(400);
  });

  it("cannot put a section on another school's class", async () => {
    const theirs = await call(otherAdmin, 'POST', '/academic-years', { startYear: 2027 });
    const res = await call(otherAdmin, 'POST', '/sections', {
      academicYearId: theirs.json().id,
      classId: class1,
      name: 'A',
    });
    expect(res.statusCode).toBe(404);
  });

  it('sets subject teachers for a section and replaces the list on save', async () => {
    const maths = (
      await call(admin, 'POST', '/subjects', { name: 'Mathematics', code: 'MAT' })
    ).json();
    const english = (await call(admin, 'POST', '/subjects', { name: 'English' })).json();

    const first = await call(admin, 'PUT', `/sections/${sectionA}/subjects`, {
      subjects: [
        { subjectId: maths.id, teacherMembershipId: teacher.membershipId },
        { subjectId: english.id },
      ],
    });
    expect(first.statusCode).toBe(200);

    await call(admin, 'PUT', `/sections/${sectionA}/subjects`, {
      subjects: [{ subjectId: maths.id, teacherMembershipId: teacher.membershipId }],
    });
    const list = (await call(teacher, 'GET', `/sections/${sectionA}/subjects`)).json();
    expect(list).toEqual([
      {
        subjectId: maths.id,
        subjectName: 'Mathematics',
        teacherMembershipId: teacher.membershipId,
      },
    ]);
  });
});

describe('holidays (FR-SET-05)', () => {
  let yearId: string;
  let holidayId: string;

  beforeAll(async () => {
    const years = (await call(admin, 'GET', '/academic-years')).json();
    yearId = years.find((y: { label: string }) => y.label === '2027-28').id;
  });

  it('adds a one-day holiday for everyone with the notice on by default', async () => {
    const res = await call(admin, 'POST', '/holidays', {
      academicYearId: yearId,
      fromDate: '2027-08-15',
      name: 'Independence Day',
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      toDate: '2027-08-15',
      audience: 'everyone',
      classIds: [],
      notifyOnAdd: true,
      remindDayBefore: true,
    });
    holidayId = res.json().id;
  });

  it('keeps holidays inside the academic year', async () => {
    const res = await call(admin, 'POST', '/holidays', {
      academicYearId: yearId,
      fromDate: '2028-04-10',
      name: 'Too late',
    });
    expect(res.statusCode).toBe(400);
  });

  it('allows class-specific student holidays but not class-specific staff ones', async () => {
    const classes = (await call(admin, 'GET', '/classes')).json();
    const ok = await call(admin, 'POST', '/holidays', {
      academicYearId: yearId,
      fromDate: '2027-11-01',
      toDate: '2027-11-03',
      name: 'Pre-primary break',
      audience: 'students',
      classIds: [classes[0].id],
    });
    expect(ok.statusCode).toBe(201);
    const bad = await call(admin, 'POST', '/holidays', {
      academicYearId: yearId,
      fromDate: '2027-11-05',
      name: 'Staff day',
      audience: 'staff',
      classIds: [classes[0].id],
    });
    expect(bad.statusCode).toBe(400);
  });

  it('edits and removes a holiday', async () => {
    const edit = await call(admin, 'PATCH', `/holidays/${holidayId}`, {
      name: 'Independence Day 🇮🇳',
    });
    expect(edit.statusCode).toBe(200);
    expect((await call(teacher, 'DELETE', `/holidays/${holidayId}`)).statusCode).toBe(403);
    expect((await call(admin, 'DELETE', `/holidays/${holidayId}`)).statusCode).toBe(204);
    const list = (await call(admin, 'GET', `/holidays?academicYearId=${yearId}`)).json();
    expect(list.map((x: { name: string }) => x.name)).toEqual(['Pre-primary break']);
  });
});
