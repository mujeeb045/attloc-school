import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  and,
  closeResolvedConcerns,
  concern,
  eq,
  escalateConcerns,
  guardian,
  message,
  schoolMembership,
} from '@attloc/db';
import type { Auth } from '../src/auth.js';
import { dueAfter } from '../src/modules/messages/concerns.js';
import { as, seedSchool, startHarness, type Harness } from './harness.js';

let h: Harness;
let admin: Auth;
let teacher: Auth;
let otherTeacher: Auth;
let parent: Auth;
let otherParent: Auth;
const kids: Record<string, string> = {};

const call = (auth: Auth, method: string, url: string, payload?: object) =>
  h.app.inject({
    method: method as 'GET',
    url: `/v1${url}`,
    headers: as(auth),
    ...(payload ? { payload } : {}),
  });

async function parentAuth(name: string): Promise<Auth> {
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
    .where(and(eq(guardian.schoolId, admin.schoolId), eq(guardian.name, name)));
  return {
    userId: g!.userId!,
    schoolId: admin.schoolId,
    membershipId: g!.membershipId,
    roles: ['parent'],
  };
}

const alertsTo = (userId: string) =>
  h.platform
    .select({ title: message.title })
    .from(message)
    .where(and(eq(message.userId, userId), eq(message.purpose, 'alert')));

beforeAll(async () => {
  h = await startHarness();
  [admin, teacher, otherTeacher] = (
    await seedSchool(h.platform, [['admin'], ['teacher'], ['teacher']])
  ).members as [Auth, Auth, Auth];
  const year = (await call(admin, 'POST', '/academic-years', { startYear: 2026 })).json();
  const classId = (await call(admin, 'POST', '/classes', { names: ['2'] })).json()[0].id;
  const sectionId = (
    await call(admin, 'POST', '/sections', {
      academicYearId: year.id,
      classId,
      name: 'A',
      classTeacherMembershipId: teacher.membershipId,
    })
  ).json().id;
  const base = 9833300000 + Math.floor(Math.random() * 9000) * 10;
  for (const [i, n] of ['Nida', 'Omar'].entries()) {
    kids[n] = (
      await call(admin, 'POST', '/students', {
        firstName: n,
        admittedOn: '2026-06-01',
        enrolment: { classId, sectionId },
        guardians: [{ relation: 'mother', name: `${n} mother`, mobile: String(base + i) }],
      })
    ).json().id;
  }
  parent = await parentAuth('Nida mother');
  otherParent = await parentAuth('Omar mother');
});

afterAll(async () => {
  await h.close();
});

describe('parent concerns (FR-NOT-12)', () => {
  let id: string;

  it('waits 48 hours not counting Sundays', () => {
    // Friday 10 am IST + 48 hours = Sunday 10 am, which moves to Monday 10 am.
    const fri = new Date('2027-01-15T10:00:00+05:30');
    expect(dueAfter(fri, 48).toISOString()).toBe(
      new Date('2027-01-18T10:00:00+05:30').toISOString(),
    );
  });

  it('lets a parent raise a concern about their own child, sent to the class teacher', async () => {
    expect(
      (
        await call(parent, 'POST', '/concerns', {
          studentId: kids.Omar,
          category: 'bullying',
          title: 'Not mine',
          description: 'This is not my child at all.',
        })
      ).statusCode,
    ).toBe(403);
    const res = await call(parent, 'POST', '/concerns', {
      studentId: kids.Nida,
      category: 'bullying',
      title: 'Teased on the bus',
      description: 'Nida says older children tease her on the school bus every day.',
    });
    expect(res.statusCode).toBe(201);
    id = res.json().id;
    expect(await alertsTo(teacher.userId)).toEqual([{ title: 'New concern about Nida' }]);
    const ids = async (a: Auth) =>
      (await call(a, 'GET', '/concerns')).json().concerns.map((c: { id: string }) => c.id);
    expect(await ids(parent)).toEqual([id]);
    expect(await ids(teacher)).toEqual([id]);
    expect(await ids(admin)).toEqual([id]);
    expect(await ids(otherTeacher)).toEqual([]);
    expect(await ids(otherParent)).toEqual([]);
    expect((await call(otherParent, 'GET', `/concerns/${id}`)).statusCode).toBe(403);
  });

  it('escalates to the Admins when nobody replies in time', async () => {
    await escalateConcerns(h.platform, new Date());
    expect(await alertsTo(admin.userId)).toEqual([]);
    await escalateConcerns(h.platform, new Date(Date.now() + 10 * 86_400_000));
    expect(await alertsTo(admin.userId)).toEqual([
      { title: 'Concern not answered: Teased on the bus' },
    ]);
    const [c] = await h.platform.select().from(concern).where(eq(concern.id, id));
    expect(c!.escalatedAt).not.toBeNull();
  });

  it('keeps staff notes from the parent, and a staff reply moves it in progress', async () => {
    await call(teacher, 'POST', `/concerns/${id}/messages`, {
      body: 'Checked with the bus attendant; will move her seat.',
      internal: true,
    });
    await call(teacher, 'POST', `/concerns/${id}/messages`, {
      body: 'Thank you for telling us. We have spoken to the bus attendant.',
    });
    expect(
      (await call(parent, 'POST', `/concerns/${id}/messages`, { body: 'x', internal: true }))
        .statusCode,
    ).toBe(400);
    const seen = (await call(parent, 'GET', `/concerns/${id}`)).json();
    expect(seen.status).toBe('in_progress');
    expect(seen.messages.map((m: { body: string }) => m.body)).toEqual([
      'No reply in time, so this was sent to the Admins as well.',
      'Thank you for telling us. We have spoken to the bus attendant.',
    ]);
    const staff = (await call(teacher, 'GET', `/concerns/${id}`)).json();
    expect(staff.messages).toHaveLength(3);
    expect(await alertsTo(parent.userId)).toEqual([{ title: 'School replied: Teased on the bus' }]);
  });

  it('lets the parent reopen a resolved concern, and closes it after 7 days', async () => {
    expect(
      (await call(parent, 'POST', `/concerns/${id}/status`, { status: 'resolved' })).statusCode,
    ).toBe(400);
    await call(teacher, 'POST', `/concerns/${id}/status`, { status: 'resolved' });
    await call(parent, 'POST', `/concerns/${id}/status`, { status: 'open' });
    let c = (await call(parent, 'GET', `/concerns/${id}`)).json();
    expect(c.status).toBe('open');
    await call(admin, 'POST', `/concerns/${id}/status`, { status: 'resolved' });
    await closeResolvedConcerns(h.platform, new Date(Date.now() + 3 * 86_400_000));
    expect((await call(parent, 'GET', `/concerns/${id}`)).json().status).toBe('resolved');
    await closeResolvedConcerns(h.platform, new Date(Date.now() + 8 * 86_400_000));
    c = (await call(parent, 'GET', `/concerns/${id}`)).json();
    expect(c.status).toBe('closed');
    expect(
      (await call(parent, 'POST', `/concerns/${id}/messages`, { body: 'Again' })).statusCode,
    ).toBe(400);
  });
});
