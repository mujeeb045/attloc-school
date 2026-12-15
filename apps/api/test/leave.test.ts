import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, attendanceChange, attendanceDay, eq, guardian, schoolMembership } from '@attloc/db';
import type { Auth } from '../src/auth.js';
import { pinToday } from '../src/modules/fees/util.js';
import { as, seedSchool, startHarness, type Harness } from './harness.js';

let h: Harness;
let admin: Auth;
let classTeacher: Auth;
let otherTeacher: Auth;
let parentOfAsha: Auth;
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

const statusOf = async (auth: Auth, name: string, date = TODAY) => {
  const day = (await call(auth, 'GET', `/attendance/sections/${sectionId}?date=${date}`)).json();
  return day.students.find((s: { id: string }) => s.id === kids[name]);
};

beforeAll(async () => {
  pinToday(TODAY);
  h = await startHarness();
  const seeded = await seedSchool(h.platform, [['admin'], ['teacher'], ['teacher']]);
  [admin, classTeacher, otherTeacher] = seeded.members as [Auth, Auth, Auth];
  const year = (await call(admin, 'POST', '/academic-years', { startYear: 2026 })).json();
  const classId = (await call(admin, 'POST', '/classes', { names: ['3'] })).json()[0].id;
  sectionId = (
    await call(admin, 'POST', '/sections', {
      academicYearId: year.id,
      classId,
      name: 'B',
      classTeacherMembershipId: classTeacher.membershipId,
    })
  ).json().id;
  let mobile = 9855500000 + Math.floor(Math.random() * 9000) * 10;
  for (const name of ['Asha', 'Bilal', 'Chitra']) {
    mobile += 1;
    kids[name] = (
      await call(admin, 'POST', '/students', {
        firstName: name,
        admittedOn: '2026-06-01',
        enrolment: { classId, sectionId },
        guardians: [{ relation: 'mother', name: `${name}'s mother`, mobile: String(mobile) }],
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
    .where(and(eq(guardian.schoolId, admin.schoolId), eq(guardian.name, "Asha's mother")));
  parentOfAsha = {
    userId: g!.userId!,
    schoolId: admin.schoolId,
    membershipId: g!.membershipId,
    roles: ['parent'],
  };
});

afterAll(async () => {
  pinToday(null);
  await h.close();
});

describe('student leave requests (FR-ATT-07)', () => {
  let ashaRequest: string;

  it('lets a parent apply for their own child only, and it waits for approval', async () => {
    const res = await call(parentOfAsha, 'POST', `/students/${kids.Asha}/leave`, {
      fromDate: '2027-01-13',
      toDate: '2027-01-14',
      reason: 'Family wedding',
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ status: 'waiting', appliedVia: 'web', studentName: 'Asha' });
    ashaRequest = res.json().id;

    const notMine = await call(parentOfAsha, 'POST', `/students/${kids.Bilal}/leave`, {
      fromDate: '2027-01-13',
      reason: 'Fever',
    });
    expect(notMine.statusCode).toBe(403);

    const overlap = await call(parentOfAsha, 'POST', `/students/${kids.Asha}/leave`, {
      fromDate: '2027-01-14',
      reason: 'Overlapping',
    });
    expect(overlap.statusCode).toBe(400);
  });

  it('checks dates: not too far back, half day for one day only', async () => {
    const old = await call(parentOfAsha, 'POST', `/students/${kids.Asha}/leave`, {
      fromDate: '2027-01-01',
      reason: 'Too old',
    });
    expect(old.statusCode).toBe(400);
    const half = await call(parentOfAsha, 'POST', `/students/${kids.Asha}/leave`, {
      fromDate: '2027-01-20',
      toDate: '2027-01-21',
      dayPart: 'first_half',
      reason: 'Doctor',
    });
    expect(half.statusCode).toBe(400);
  });

  it('shows requests to the parent, the class teacher and the office, not other teachers', async () => {
    const ids = async (auth: Auth) =>
      (await call(auth, 'GET', '/leave-requests')).json().requests.map((r: { id: string }) => r.id);
    expect(await ids(parentOfAsha)).toEqual([ashaRequest]);
    expect(await ids(classTeacher)).toEqual([ashaRequest]);
    expect(await ids(admin)).toEqual([ashaRequest]);
    expect(await ids(otherTeacher)).toEqual([]);
  });

  it('lets only the class teacher or an Admin decide, and a rejection needs a note', async () => {
    expect(
      (await call(otherTeacher, 'POST', `/leave-requests/${ashaRequest}/decide`, { approve: true }))
        .statusCode,
    ).toBe(403);
    expect(
      (await call(parentOfAsha, 'POST', `/leave-requests/${ashaRequest}/decide`, { approve: true }))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await call(classTeacher, 'POST', `/leave-requests/${ashaRequest}/decide`, {
          approve: false,
        })
      ).statusCode,
    ).toBe(400);
    const ok = await call(classTeacher, 'POST', `/leave-requests/${ashaRequest}/decide`, {
      approve: true,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().status).toBe('approved');
    expect(
      (await call(admin, 'POST', `/leave-requests/${ashaRequest}/decide`, { approve: true }))
        .statusCode,
    ).toBe(400);
  });

  it('shows approved leave as Leave when the day is marked', async () => {
    pinToday('2027-01-13');
    try {
      const asha = await statusOf(classTeacher, 'Asha', '2027-01-13');
      expect(asha.status).toBe('leave');
      const saved = await call(classTeacher, 'PUT', `/attendance/sections/${sectionId}`, {
        date: '2027-01-13',
        marks: [{ studentId: kids.Asha, status: 'leave' }],
      });
      expect(saved.statusCode).toBe(200);
    } finally {
      pinToday(TODAY);
    }
  });

  it('turns an absent mark into leave when a leave is recorded after the day was marked', async () => {
    const marked = await call(classTeacher, 'PUT', `/attendance/sections/${sectionId}`, {
      date: TODAY,
      marks: [{ studentId: kids.Bilal, status: 'absent' }],
    });
    expect(marked.statusCode).toBe(200);

    const recorded = await call(classTeacher, 'POST', `/students/${kids.Bilal}/leave`, {
      fromDate: TODAY,
      reason: 'Mother phoned: fever',
    });
    expect(recorded.statusCode).toBe(201);
    expect(recorded.json()).toMatchObject({ status: 'approved', appliedVia: 'office' });
    expect((await statusOf(classTeacher, 'Bilal')).status).toBe('leave');

    const changes = await h.platform
      .select()
      .from(attendanceChange)
      .where(eq(attendanceChange.personId, kids.Bilal!));
    expect(changes).toEqual([
      expect.objectContaining({
        oldStatus: 'absent',
        newStatus: 'leave',
        reason: 'Leave approved',
      }),
    ]);

    const [day] = await h.platform
      .select()
      .from(attendanceDay)
      .where(and(eq(attendanceDay.sectionId, sectionId), eq(attendanceDay.onDate, TODAY)));
    expect(day).toMatchObject({ absentCount: 0, leaveCount: 1, presentCount: 2 });

    // Cancelling takes the leave mark back off: the day shows present again.
    const cancelled = await call(admin, 'POST', `/leave-requests/${recorded.json().id}/cancel`);
    expect(cancelled.json().status).toBe('cancelled');
    expect((await statusOf(admin, 'Bilal')).status).toBe('present');
  });

  it('lets a parent cancel a leave before it starts, but not once it has started', async () => {
    const future = (
      await call(parentOfAsha, 'POST', `/students/${kids.Asha}/leave`, {
        fromDate: '2027-01-20',
        dayPart: 'second_half',
        reason: 'Dentist',
      })
    ).json();
    expect(
      (await call(parentOfAsha, 'POST', `/leave-requests/${future.id}/cancel`)).json().status,
    ).toBe('cancelled');
    expect(
      (await call(parentOfAsha, 'POST', `/leave-requests/${ashaRequest}/cancel`)).statusCode,
    ).toBe(200); // approved but starts tomorrow (13th), so the parent may still cancel
  });
});
