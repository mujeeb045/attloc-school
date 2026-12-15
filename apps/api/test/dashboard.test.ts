import { generateKeyPairSync } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { staffMember } from '@attloc/db';
import type { Auth } from '../src/auth.js';
import { pinToday } from '../src/modules/fees/util.js';
import { as, seedSchool, startHarness, type Harness } from './harness.js';

let h: Harness;
let admin: Auth;
let accountant: Auth;
let teacher: Auth;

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
  [admin, accountant, teacher] = (
    await seedSchool(h.platform, [['admin'], ['accountant'], ['teacher']])
  ).members as [Auth, Auth, Auth];
  for (const a of [admin, accountant, teacher]) {
    await h.platform.insert(staffMember).values({
      schoolId: a.schoolId,
      name: a.roles[0]!,
      membershipId: a.membershipId,
      userId: a.userId,
    });
  }
  const year = (await call(admin, 'POST', '/academic-years', { startYear: 2026 })).json();
  const classId = (await call(admin, 'POST', '/classes', { names: ['2'] })).json()[0].id;
  const mk = (name: string) =>
    call(admin, 'POST', '/sections', {
      academicYearId: year.id,
      classId,
      name,
      classTeacherMembershipId: teacher.membershipId,
    }).then((r) => r.json().id as string);
  const a = await mk('A');
  await mk('B');
  const kids: string[] = [];
  for (const name of ['Noor', 'Zara', 'Ravi']) {
    kids.push(
      (
        await call(admin, 'POST', '/students', {
          firstName: name,
          admittedOn: '2026-06-01',
          enrolment: { classId, sectionId: a },
          guardians: [
            {
              relation: 'mother',
              name: `Mother of ${name}`,
              mobile: String(9866600000 + Math.floor(Math.random() * 99999)),
            },
          ],
        })
      ).json().id,
    );
  }
  await call(teacher, 'PUT', `/attendance/sections/${a}`, {
    date: TODAY,
    marks: [
      { studentId: kids[0], status: 'absent' },
      { studentId: kids[1], status: 'late' },
    ],
  });
  // Tuition of ₹5,000 due 10 January (overdue) and ₹5,000 due 10 February.
  const tuition = (await call(accountant, 'GET', '/fee-heads')).json()[0].id;
  const fs = await call(accountant, 'PUT', '/fee-structures', {
    academicYearId: year.id,
    classId,
    items: [
      {
        feeHeadId: tuition,
        frequency: 'monthly',
        instalmentLabel: 'January',
        dueOn: '2027-01-10',
        amountPaise: 500_000,
      },
      {
        feeHeadId: tuition,
        frequency: 'monthly',
        instalmentLabel: 'February',
        dueOn: '2027-02-10',
        amountPaise: 500_000,
      },
    ],
  });
  await call(accountant, 'POST', `/fee-structures/${fs.json().id}/publish`, {});
  for (const [paidOn, amountPaise] of [
    ['2027-01-12', 200_000],
    ['2027-01-05', 100_000],
  ] as const) {
    const p = await call(accountant, 'POST', '/payments', {
      studentId: kids[2],
      amountPaise,
      mode: 'cash',
      paidOn,
    });
    expect(p.statusCode).toBe(201);
  }
});

afterAll(async () => {
  pinToday(null);
  await h.close();
});

describe('office dashboard (FR-DSH-01)', () => {
  it('shows today at a glance', async () => {
    const res = await call(admin, 'GET', '/dashboard');
    expect(res.statusCode).toBe(200);
    const d = res.json();
    expect(d.date).toBe(TODAY);
    expect(d.students).toEqual({
      sections: 2,
      sectionsMarked: 1,
      present: 2, // late counts as present
      absent: 1,
      late: 1,
      leave: 0,
    });
    expect(d.staff).toMatchObject({ total: 3, in: 0, notIn: 3, leave: 0 });
    // 3 students × ₹10,000 billed, ₹3,000 paid; January (₹5,000 each) is overdue.
    expect(d.fees).toEqual({
      todayPaise: 200_000,
      monthPaise: 300_000,
      outstandingPaise: 2_700_000,
      overduePaise: 1_200_000,
    });
    expect(d.todo).toEqual({
      studentLeave: 0,
      staffLeave: 0,
      phones: 0,
      admissions: 0,
      concerns: 0,
    });
    expect(d.plan).toMatchObject({ students: 3 });
  });

  it('gives Accountants no Admin approvals, and teachers nothing', async () => {
    const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const phone = await call(teacher, 'POST', '/checkin/devices', {
      publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    });
    expect(phone.statusCode).toBe(201);
    const forAdmin = (await call(admin, 'GET', '/dashboard')).json();
    const forAccountant = (await call(accountant, 'GET', '/dashboard')).json();
    expect(forAdmin.todo.phones).toBe(1);
    expect(forAccountant.todo).toEqual({
      studentLeave: 0,
      staffLeave: 0,
      phones: 0,
      admissions: 0,
      concerns: 0,
    });
    expect((await call(teacher, 'GET', '/dashboard')).statusCode).toBe(403);
  });
});
