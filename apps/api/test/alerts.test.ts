import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  and,
  eq,
  isReminderDay,
  message,
  queueFeeReminders,
  schoolSubscription,
  studentDue,
} from '@attloc/db';
import type { Auth } from '../src/auth.js';
import { pinToday } from '../src/modules/fees/util.js';
import { as, seedSchool, startHarness, type Harness } from './harness.js';

let h: Harness;
let admin: Auth;
let teacher: Auth;
let sectionId: string;
let yearId: string;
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

const alertsFor = (studentId: string, purpose: 'alert' | 'fee_reminder' = 'alert') =>
  h.platform
    .select()
    .from(message)
    .where(and(eq(message.studentId, studentId), eq(message.purpose, purpose)));

beforeAll(async () => {
  pinToday(TODAY);
  h = await startHarness();
  [admin, teacher] = (await seedSchool(h.platform, [['admin'], ['teacher']])).members as [
    Auth,
    Auth,
  ];
  // Automatic alerts are a Pro feature.
  await h.platform.insert(schoolSubscription).values({
    schoolId: admin.schoolId,
    planCode: 'pro_300',
    status: 'active',
    startsOn: '2026-04-01',
    endsOn: '2027-03-31',
    source: 'upgrade',
  });
  yearId = (await call(admin, 'POST', '/academic-years', { startYear: 2026 })).json().id;
  const classId = (await call(admin, 'POST', '/classes', { names: ['8'] })).json()[0].id;
  sectionId = (
    await call(admin, 'POST', '/sections', {
      academicYearId: yearId,
      classId,
      name: 'A',
      classTeacherMembershipId: teacher.membershipId,
    })
  ).json().id;
  const base = 9822200000 + Math.floor(Math.random() * 9000) * 10;
  for (const [i, name] of ['Farhan', 'Gita'].entries()) {
    kids[name] = (
      await call(admin, 'POST', '/students', {
        firstName: name,
        admittedOn: '2026-06-01',
        enrolment: { classId, sectionId },
        guardians: [
          { relation: 'father', name: `${name} father`, mobile: String(base + i * 2 + 1) },
          { relation: 'mother', name: `${name} mother`, mobile: String(base + i * 2 + 2) },
        ],
      })
    ).json().id;
  }
});

afterAll(async () => {
  pinToday(null);
  await h.close();
});

describe('absence alerts (FR-NOT-03)', () => {
  it('tells both parents when a child is marked absent today, once', async () => {
    const mark = () =>
      call(teacher, 'PUT', `/attendance/sections/${sectionId}`, {
        date: TODAY,
        marks: [{ studentId: kids.Farhan, status: 'absent' }],
      });
    expect((await mark()).statusCode).toBe(200);
    const alerts = await alertsFor(kids.Farhan!);
    expect(alerts).toHaveLength(2);
    expect(alerts[0]!.body).toContain('Farhan was marked absent today, 12-01-2027');
    await mark();
    expect(await alertsFor(kids.Farhan!)).toHaveLength(2);
    expect(await alertsFor(kids.Gita!)).toHaveLength(0);
  });

  it('sends nothing for earlier days or when the school turns alerts off', async () => {
    await call(admin, 'PUT', `/attendance/sections/${sectionId}`, {
      date: '2027-01-11',
      marks: [{ studentId: kids.Gita, status: 'absent' }],
    });
    expect(await alertsFor(kids.Gita!)).toHaveLength(0);
    const settings = (await call(admin, 'GET', '/message-settings')).json();
    expect(settings.feeReminders.daysBefore).toBe(3);
    await call(admin, 'PUT', '/message-settings', { ...settings, absenceAlertOn: false });
    await call(admin, 'PUT', `/attendance/sections/${sectionId}`, {
      date: TODAY,
      marks: [
        { studentId: kids.Farhan, status: 'absent' },
        { studentId: kids.Gita, status: 'absent' },
      ],
      reason: 'Gita left early',
    });
    expect(await alertsFor(kids.Gita!)).toHaveLength(0);
    expect((await call(teacher, 'PUT', '/message-settings', settings)).statusCode).toBe(403);
    await call(admin, 'PUT', '/message-settings', settings);
  });
});

describe('fee reminders (FR-NOT-04)', () => {
  const rule = {
    daysBefore: 3,
    onDueDate: true,
    firstDaysAfter: 7,
    repeatEveryDays: 15,
    repeatMax: 3,
  };

  it('picks the reminder days from the rule', () => {
    const due = '2027-01-15';
    const on = (d: string) => isReminderDay(rule, due, d);
    expect(on('2027-01-12')).toBe(true); // 3 days before
    expect(on('2027-01-13')).toBe(false);
    expect(on('2027-01-15')).toBe(true);
    expect(on('2027-01-22')).toBe(true); // 7 after
    expect(on('2027-02-06')).toBe(true); // + 15
    expect(on('2027-03-08')).toBe(true); // third repeat
    expect(on('2027-03-23')).toBe(false); // past the third repeat
  });

  it('sends each parent one reminder a day for their dues, and never twice', async () => {
    const due = (studentId: string, label: string, dueOn: string, amountPaise: number) => ({
      schoolId: admin.schoolId,
      studentId,
      academicYearId: yearId,
      label,
      dueOn,
      amountPaise,
    });
    await h.platform
      .insert(studentDue)
      .values([
        due(kids.Farhan!, 'Term 3 tuition', '2027-01-15', 1_200_000),
        due(kids.Farhan!, 'Bus fee January', '2027-01-15', 150_000),
        due(kids.Gita!, 'Term 3 tuition', '2027-01-20', 1_200_000),
      ]);
    await queueFeeReminders(h.platform, TODAY);
    const sent = await alertsFor(kids.Farhan!, 'fee_reminder');
    expect(sent).toHaveLength(2); // father and mother, one message each
    expect(sent[0]!.title).toBe('Fee reminder: ₹13,500');
    expect(sent[0]!.body).toContain('Farhan: Term 3 tuition ₹12,000, due 15-01-2027');
    expect(await alertsFor(kids.Gita!, 'fee_reminder')).toHaveLength(0);
    await queueFeeReminders(h.platform, TODAY);
    expect(await alertsFor(kids.Farhan!, 'fee_reminder')).toHaveLength(2);
  });

  it('catches up after a Sunday', async () => {
    // Gita's due on 20 Jan: 3 days before is Sunday 17 Jan, so it goes on Monday 18 Jan.
    await queueFeeReminders(h.platform, '2027-01-17');
    expect(await alertsFor(kids.Gita!, 'fee_reminder')).toHaveLength(0);
    await queueFeeReminders(h.platform, '2027-01-18');
    expect(await alertsFor(kids.Gita!, 'fee_reminder')).toHaveLength(2);
  });
});
