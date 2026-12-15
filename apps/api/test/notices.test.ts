import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  and,
  deviceSession,
  eq,
  guardian,
  message,
  schoolMembership,
  sendQueuedPush,
  type PushSender,
} from '@attloc/db';
import type { Auth } from '../src/auth.js';
import { as, seedSchool, startHarness, type Harness } from './harness.js';

let h: Harness;
let admin: Auth;
let teacher: Auth;
let otherTeacher: Auth;
let sectionA: string;
let sectionB: string;
let classId: string;
const parents: Record<string, Auth> = {};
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

beforeAll(async () => {
  h = await startHarness();
  [admin, teacher, otherTeacher] = (
    await seedSchool(h.platform, [['admin'], ['teacher'], ['teacher']])
  ).members as [Auth, Auth, Auth];
  const year = (await call(admin, 'POST', '/academic-years', { startYear: 2026 })).json();
  classId = (await call(admin, 'POST', '/classes', { names: ['7'] })).json()[0].id;
  sectionA = (
    await call(admin, 'POST', '/sections', {
      academicYearId: year.id,
      classId,
      name: 'A',
      classTeacherMembershipId: teacher.membershipId,
    })
  ).json().id;
  sectionB = (
    await call(admin, 'POST', '/sections', { academicYearId: year.id, classId, name: 'B' })
  ).json().id;
  const base = 9811100000 + Math.floor(Math.random() * 9000) * 10;
  // Asha and Arjun are siblings (same mother); Bina is in 7 B.
  const add = (first: string, sectionId: string, mother: string, mobile: number) =>
    call(admin, 'POST', '/students', {
      firstName: first,
      admittedOn: '2026-06-01',
      enrolment: { classId, sectionId },
      guardians: [{ relation: 'mother', name: mother, mobile: String(mobile) }],
    });
  kids.Asha = (await add('Asha', sectionA, 'Rukhsana', base + 1)).json().id;
  kids.Arjun = (await add('Arjun', sectionA, 'Rukhsana', base + 1)).json().id;
  kids.Bina = (await add('Bina', sectionB, 'Lakshmi', base + 2)).json().id;
  parents.rukhsana = await parentAuth('Rukhsana');
  parents.lakshmi = await parentAuth('Lakshmi');
});

afterAll(async () => {
  await h.close();
});

describe('notices (FR-NOT-01)', () => {
  let schoolNotice: string;

  it('reaches each parent once, even with two children', async () => {
    const preview = await call(admin, 'POST', '/notices/preview', {
      title: 'Sports day',
      body: 'Sports day is on Saturday. Children come in house colours.',
      audience: 'school',
    });
    expect(preview.json().people).toBe(2);
    const res = await call(admin, 'POST', '/notices', {
      title: 'Sports day',
      body: 'Sports day is on Saturday. Children come in house colours.',
      audience: 'school',
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().recipientCount).toBe(2);
    schoolNotice = res.json().id;
  });

  it('lets a teacher send to their own section only', async () => {
    const own = await call(teacher, 'POST', '/notices', {
      title: 'Homework',
      body: 'Finish chapter 4 exercises by Monday.',
      audience: 'sections',
      audienceIds: [sectionA],
    });
    expect(own.statusCode).toBe(201);
    expect(own.json().recipientCount).toBe(1);
    for (const body of [
      { audience: 'sections', audienceIds: [sectionB] },
      { audience: 'school' },
      { audience: 'students', audienceIds: [kids.Bina] },
      { audience: 'all_staff' },
    ]) {
      const r = await call(teacher, 'POST', '/notices', {
        title: 'Nope',
        body: 'Not allowed',
        ...body,
      });
      expect(r.statusCode).toBe(403);
    }
    const audiences = (await call(teacher, 'GET', '/notices/audiences')).json();
    expect(audiences.sections.map((s: { id: string }) => s.id)).toEqual([sectionA]);
    expect((await call(otherTeacher, 'GET', '/notices/audiences')).json().sections).toEqual([]);
  });

  it('sends staff notices to staff, not parents', async () => {
    const r = await call(admin, 'POST', '/notices', {
      title: 'Staff meeting',
      body: 'Staff meeting at 3 pm in the library.',
      audience: 'teachers',
    });
    expect(r.json().recipientCount).toBe(2);
    const inbox = (await call(teacher, 'GET', '/inbox')).json();
    expect(inbox.items.map((i: { title: string }) => i.title)).toEqual(['Staff meeting']);
    expect((await call(parents.lakshmi!, 'GET', '/inbox')).json().items).toHaveLength(1);
  });

  it('shows the inbox with read state, and counts readers', async () => {
    const inbox = (await call(parents.rukhsana!, 'GET', '/inbox')).json();
    expect(inbox.items.map((i: { title: string }) => i.title)).toEqual(['Homework', 'Sports day']);
    expect(inbox.unread).toBe(2);
    const sports = inbox.items.find((i: { title: string }) => i.title === 'Sports day');
    expect(sports.body).toContain('house colours');
    await call(parents.rukhsana!, 'POST', `/inbox/${sports.id}/read`);
    expect((await call(parents.rukhsana!, 'GET', '/inbox')).json().unread).toBe(1);
    expect((await call(parents.lakshmi!, 'POST', `/inbox/${sports.id}/read`)).statusCode).toBe(404);

    const list = (await call(admin, 'GET', '/notices')).json().notices;
    expect(list.find((n: { id: string }) => n.id === schoolNotice)).toMatchObject({
      recipientCount: 2,
      readCount: 1,
    });
    expect((await call(teacher, 'GET', '/notices')).json().notices).toHaveLength(1);
    const report = (await call(admin, 'GET', `/notices/${schoolNotice}/report`)).json();
    expect(report.people).toHaveLength(2);
    expect(report.people.filter((p: { readAt: string | null }) => p.readAt)).toHaveLength(1);
  });

  it('pushes to signed-in phones and marks the rest as having no app', async () => {
    await h.platform.insert(deviceSession).values({
      userId: parents.rukhsana!.userId,
      platform: 'android',
      deviceId: 'test-phone',
      tokenHash: `t${Date.now()}`,
      pushToken: 'fcm-token-rukhsana',
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const sent: string[] = [];
    const sender: PushSender = {
      name: 'test',
      async send(p) {
        sent.push(`${p.token}:${p.title}`);
        return { ok: true, id: 'x1' };
      },
    };
    await sendQueuedPush(h.platform, sender);
    expect(sent).toContain('fcm-token-rukhsana:Sports day');
    const rows = await h.platform
      .select({ userId: message.userId, status: message.status })
      .from(message)
      .where(eq(message.noticeId, schoolNotice));
    expect(rows.find((r) => r.userId === parents.rukhsana!.userId)?.status).toBe('sent');
    expect(rows.find((r) => r.userId === parents.lakshmi!.userId)?.status).toBe('no_app');
  });
});
