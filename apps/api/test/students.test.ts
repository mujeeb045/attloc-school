import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  auditLog,
  enrolment,
  eq,
  schoolMembership,
  studentSensitive,
  userAccount,
  and,
} from '@attloc/db';
import type { Auth } from '../src/auth.js';
import { as, seedSchool, startHarness, type Harness } from './harness.js';

let h: Harness;
let admin: Auth;
let accountant: Auth;
let classTeacher: Auth;
let otherTeacher: Auth;
let otherAdmin: Auth;
let yearId: string;
let nextYearId: string;
let class1: string;
let class2: string;
let sectionA: string;
let sectionB: string;

const call = (auth: Auth, method: string, url: string, payload?: object) =>
  h.app.inject({
    method: method as 'GET',
    url: `/v1${url}`,
    headers: as(auth),
    ...(payload ? { payload } : {}),
  });

beforeAll(async () => {
  h = await startHarness();
  const s = await seedSchool(h.platform, [['admin'], ['accountant'], ['teacher'], ['teacher']]);
  [admin, accountant, classTeacher, otherTeacher] = s.members as [Auth, Auth, Auth, Auth];
  otherAdmin = (await seedSchool(h.platform, [['admin']])).members[0]!;

  yearId = (await call(admin, 'POST', '/academic-years', { startYear: 2026 })).json().id;
  nextYearId = (await call(admin, 'POST', '/academic-years', { startYear: 2027 })).json().id;
  const classes = (await call(admin, 'POST', '/classes', { names: ['1', '2'] })).json();
  [class1, class2] = classes.map((c: { id: string }) => c.id);
  sectionA = (
    await call(admin, 'POST', '/sections', {
      academicYearId: yearId,
      classId: class1,
      name: 'A',
      classTeacherMembershipId: classTeacher.membershipId,
    })
  ).json().id;
  sectionB = (
    await call(admin, 'POST', '/sections', { academicYearId: yearId, classId: class1, name: 'B' })
  ).json().id;
});

afterAll(async () => {
  await h.close();
});

const newStudent = (over: Record<string, unknown> = {}) => ({
  firstName: 'Aarav',
  lastName: 'Sharma',
  gender: 'male',
  dob: '2019-06-02',
  enrolment: { classId: class1, sectionId: sectionA, rollNo: 1 },
  guardians: [
    { relation: 'father', name: 'Rohit Sharma', mobile: '9811100001' },
    { relation: 'mother', name: 'Neha Sharma', mobile: '9811100002', receivesMessages: false },
  ],
  ...over,
});

describe('adding students (FR-STU-01, FR-STU-02, FR-ACC-06)', () => {
  let aaravId: string;

  it('adds a student with parents, a place in the current year and masked Aadhaar', async () => {
    const res = await call(
      accountant,
      'POST',
      '/students',
      newStudent({
        admissionNo: '1001',
        admittedOn: '2026-06-10',
        sensitive: { aadhaar: '2345 6789 0123', bloodGroup: 'B+', category: 'obc' },
      }),
    );
    expect(res.statusCode).toBe(201);
    const body = res.json();
    aaravId = body.id;
    expect(body).toMatchObject({
      admissionNo: '1001',
      firstName: 'Aarav',
      status: 'active',
      enrolment: { className: '1', sectionName: 'A', rollNo: 1, status: 'active' },
      sensitive: { aadhaar: 'XXXX XXXX 0123', bloodGroup: 'B+', category: 'obc' },
      hasHealthNotes: false,
    });
    expect(body.guardians).toEqual([
      expect.objectContaining({ relation: 'father', isPrimary: true, appStatus: 'invited' }),
      expect.objectContaining({ relation: 'mother', isPrimary: false, receivesMessages: false }),
    ]);
    expect(JSON.stringify(body)).not.toContain('234567890123');

    const [stored] = await h.platform
      .select()
      .from(studentSensitive)
      .where(eq(studentSensitive.studentId, aaravId));
    expect(stored!.aadhaarEncrypted).toMatch(/^v1\./);
    expect(stored!.aadhaarEncrypted).not.toContain('0123');
  });

  it('gives each parent mobile a login and a parent membership', async () => {
    const [u] = await h.platform
      .select()
      .from(userAccount)
      .where(eq(userAccount.mobile, '9811100001'));
    const [m] = await h.platform
      .select()
      .from(schoolMembership)
      .where(
        and(eq(schoolMembership.userId, u!.id), eq(schoolMembership.schoolId, admin.schoolId)),
      );
    expect(m).toMatchObject({ roles: ['parent'], status: 'invited' });
  });

  it('links a sibling to the same parent record and numbers admission automatically', async () => {
    const next = (await call(admin, 'GET', '/students/next-admission-no')).json();
    expect(next.admissionNo).toBe('1002');
    const res = await call(
      admin,
      'POST',
      '/students',
      newStudent({
        firstName: 'Diya',
        gender: 'female',
        enrolment: { classId: class1, sectionId: sectionB },
        guardians: [
          { relation: 'father', name: 'R. Sharma', mobile: '9811100001', isPrimary: true },
        ],
      }),
    );
    expect(res.statusCode).toBe(201);
    expect(res.json().admissionNo).toBe('1002');
    // The existing parent record is reused, as first entered.
    expect(res.json().guardians[0]).toMatchObject({ name: 'Rohit Sharma' });
  });

  it('refuses a repeated admission number and a section from another class', async () => {
    const dup = await call(admin, 'POST', '/students', newStudent({ admissionNo: '1001' }));
    expect(dup.statusCode).toBe(409);
    expect(dup.json().message).toBe('Another student already has that admission number.');
    const wrong = await call(
      admin,
      'POST',
      '/students',
      newStudent({ enrolment: { classId: class2, sectionId: sectionA } }),
    );
    expect(wrong.statusCode).toBe(400);
  });

  it('adds a student for next year as joining (H2)', async () => {
    const res = await call(
      admin,
      'POST',
      '/students',
      newStudent({
        firstName: 'Zoya',
        enrolment: { academicYearId: nextYearId, classId: class1 },
        guardians: [{ relation: 'mother', name: 'Sana Khan', mobile: '9811100009' }],
      }),
    );
    expect(res.statusCode).toBe(201);
    expect(res.json().enrolment).toMatchObject({ status: 'joining', yearLabel: '2027-28' });
    expect(res.json().admittedOn).toBe('2027-04-01');
  });

  it('keeps students active when a school sets up before its current year starts', async () => {
    const year = (await call(otherAdmin, 'POST', '/academic-years', { startYear: 2027 })).json();
    expect(year.isCurrent).toBe(true);
    const [cls] = (await call(otherAdmin, 'POST', '/classes', { names: ['1'] })).json();
    const res = await call(
      otherAdmin,
      'POST',
      '/students',
      newStudent({
        firstName: 'Imaan',
        enrolment: { classId: cls.id },
        guardians: [{ relation: 'father', name: 'Imran', mobile: '9811100031' }],
      }),
    );
    expect(res.statusCode).toBe(201);
    expect(res.json().enrolment).toMatchObject({ status: 'active', fromDate: '2027-04-01' });
  });

  it('lets only the office add students', async () => {
    const res = await call(classTeacher, 'POST', '/students', newStudent({ firstName: 'X' }));
    expect(res.statusCode).toBe(403);
  });

  it('only an Admin can add health notes on the form', async () => {
    const res = await call(accountant, 'POST', '/students', newStudent({ health: 'Asthma' }));
    expect(res.statusCode).toBe(403);
  });

  describe('search and list (FR-STU-04)', () => {
    it('finds by part of a name, a misspelling, admission number and parent mobile', async () => {
      const find = async (q: string) =>
        (await call(admin, 'GET', `/students?q=${encodeURIComponent(q)}`))
          .json()
          .students.map((s: { firstName: string }) => s.firstName);
      expect(await find('aar')).toEqual(['Aarav']);
      expect(await find('Arav Sharma')).toContain('Aarav');
      expect(await find('1001')).toEqual(['Aarav']);
      expect((await find('11100001')).sort()).toEqual(['Aarav', 'Diya']);
    });

    it('filters by section and shows joining students apart', async () => {
      const r = await call(admin, 'GET', `/students?sectionId=${sectionA}`);
      const a = r.json();
      expect(a.total).toBe(1);
      expect(a.students[0]).toMatchObject({ firstName: 'Aarav', parentMobile: '9811100001' });
      const joining = (await call(admin, 'GET', '/students?status=joining')).json();
      expect(joining.students.map((s: { firstName: string }) => s.firstName)).toEqual(['Zoya']);
    });

    it('shows a teacher only the sections they teach, without identity documents', async () => {
      const mine = (await call(classTeacher, 'GET', '/students')).json();
      expect(mine.students.map((s: { firstName: string }) => s.firstName)).toEqual(['Aarav']);
      expect((await call(otherTeacher, 'GET', '/students')).json().total).toBe(0);

      const profile = (await call(classTeacher, 'GET', `/students/${aaravId}`)).json();
      expect(profile.sensitive).toEqual({ bloodGroup: 'B+' });
      expect(profile.guardians[0].aadhaar).toBeUndefined();
      expect((await call(otherTeacher, 'GET', `/students/${aaravId}`)).statusCode).toBe(404);
    });

    it("never shows another school's students", async () => {
      const theirs = (await call(otherAdmin, 'GET', '/students?status=all')).json();
      expect(theirs.students.map((x: { firstName: string }) => x.firstName)).toEqual(['Imaan']);
      expect((await call(otherAdmin, 'GET', `/students/${aaravId}`)).statusCode).toBe(404);
    });
  });

  describe('health notes (FR-STU-09)', () => {
    it('lets the class teacher write and read them, and logs each view', async () => {
      const put = await call(classTeacher, 'PUT', `/students/${aaravId}/health`, {
        notes: 'Mild asthma; inhaler in bag',
      });
      expect(put.statusCode).toBe(200);
      const get = await call(classTeacher, 'GET', `/students/${aaravId}/health`);
      expect(get.json().notes).toBe('Mild asthma; inhaler in bag');
      const views = await h.platform
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.entityId, aaravId), eq(auditLog.action, 'view_health')));
      expect(views).toHaveLength(1);
      expect(
        JSON.stringify(
          await h.platform.select().from(auditLog).where(eq(auditLog.entityId, aaravId)),
        ),
      ).not.toContain('asthma');
    });

    it('keeps them from the Accountant and other teachers', async () => {
      expect((await call(accountant, 'GET', `/students/${aaravId}/health`)).statusCode).toBe(403);
      expect((await call(otherTeacher, 'GET', `/students/${aaravId}/health`)).statusCode).toBe(404);
      const office = (await call(accountant, 'GET', `/students/${aaravId}`)).json();
      expect(office).toMatchObject({ hasHealthNotes: true, canViewHealth: false });
    });
  });

  describe('changes', () => {
    it('edits details and replaces Aadhaar without logging it', async () => {
      const res = await call(accountant, 'PATCH', `/students/${aaravId}`, {
        address: '12 Lake Road',
        sensitive: { aadhaar: '987654321098' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        address: '12 Lake Road',
        sensitive: { aadhaar: 'XXXX XXXX 1098' },
      });
      const rows = await h.platform.select().from(auditLog).where(eq(auditLog.entityId, aaravId));
      expect(JSON.stringify(rows)).not.toContain('987654321098');
    });

    it('moves a student to another section and keeps the old place as history', async () => {
      const res = await call(admin, 'POST', `/students/${aaravId}/move`, {
        classId: class1,
        sectionId: sectionB,
        fromDate: '2026-12-01',
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().enrolment).toMatchObject({ sectionName: 'B', status: 'active' });
      const places = await h.platform
        .select({ status: enrolment.status, toDate: enrolment.toDate })
        .from(enrolment)
        .where(eq(enrolment.studentId, aaravId))
        .orderBy(enrolment.fromDate);
      expect(places).toEqual([
        { status: 'moved', toDate: '2026-12-01' },
        { status: 'active', toDate: null },
      ]);
      // No longer in the class teacher's section.
      expect((await call(classTeacher, 'GET', '/students')).json().total).toBe(0);
    });

    it('changes the main contact and keeps at least one parent', async () => {
      const profile = (await call(admin, 'GET', `/students/${aaravId}`)).json();
      const [father, mother] = profile.guardians;
      const res = await call(admin, 'PATCH', `/students/${aaravId}/guardians/${mother.id}`, {
        isPrimary: true,
        receivesMessages: true,
      });
      expect(res.json().guardians[0]).toMatchObject({ relation: 'mother', isPrimary: true });
      const del = await call(admin, 'DELETE', `/students/${aaravId}/guardians/${mother.id}`);
      expect(del.json().guardians).toEqual([
        expect.objectContaining({ id: father.id, isPrimary: true }),
      ]);
      const last = await call(admin, 'DELETE', `/students/${aaravId}/guardians/${father.id}`);
      expect(last.statusCode).toBe(400);
    });

    it('marks a student as left; the record stays and the place closes', async () => {
      const res = await call(admin, 'POST', `/students/${aaravId}/status`, {
        status: 'transferred',
        leftOn: '2026-12-10',
        leftReason: 'Family moved',
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ status: 'transferred', enrolment: { status: 'left' } });
      const active = (await call(admin, 'GET', '/students')).json();
      expect(active.students.map((s: { firstName: string }) => s.firstName)).toEqual(['Diya']);
      const left = (await call(admin, 'GET', '/students?status=transferred')).json();
      expect(left.total).toBe(1);
      expect(
        (
          await call(accountant, 'POST', `/students/${aaravId}/status`, {
            status: 'left',
            leftOn: '2026-12-11',
          })
        ).statusCode,
      ).toBe(403);
    });
  });
});
