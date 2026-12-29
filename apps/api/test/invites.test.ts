import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  and,
  appInvite,
  consentRecord,
  eq,
  guardian,
  logProviders,
  sql,
  message,
  queueInvites,
  schoolMembership,
  sendQueuedPaid,
} from '@attloc/db';
import type { Auth } from '../src/auth.js';
import { pinToday } from '../src/modules/fees/util.js';
import { as, seedSchool, startHarness, type Harness } from './harness.js';

let h: Harness;
let admin: Auth;
let classId: string;
let sectionId: string;
const TODAY = '2031-01-06';
const LINKS = { app: 'https://example.test/app', stop: 'https://example.test/stop' };
const addDays = (d: string, n: number) =>
  new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const call = (who: Auth | null, method: string, url: string, payload?: object) =>
  h.app.inject({
    method: method as 'GET',
    url: `/v1${url}`,
    headers: who ? as(who) : {},
    ...(payload ? { payload } : {}),
  });
let mobile = 9844400000 + Math.floor(Math.random() * 9000) * 10;
/** Parents get invitations only after a recorded WhatsApp opt-in. */
const optIn = async (studentId: string) => {
  const gs = await h.platform
    .select({ id: guardian.id, userId: guardian.userId })
    .from(guardian)
    .where(
      and(
        eq(guardian.schoolId, admin.schoolId),
        sql`${guardian.id} in (select guardian_id from student_guardian where student_id = ${studentId})`,
      ),
    );
  for (const g of gs) {
    await h.platform.insert(consentRecord).values({
      schoolId: admin.schoolId,
      guardianId: g.id,
      studentId,
      userId: g.userId!,
      noticeVersion: '2026-12-draft',
      purpose: 'whatsapp',
      method: 'in_app',
    });
  }
};
const addStudent = async (name: string, withOptIn = true) => {
  const r = await call(admin, 'POST', '/students', {
    firstName: name,
    admittedOn: '2030-06-01',
    enrolment: { classId, sectionId },
    guardians: [
      { relation: 'father', name: `${name} father`, mobile: String(++mobile) },
      { relation: 'mother', name: `${name} mother`, mobile: String(++mobile) },
    ],
  });
  expect(r.statusCode).toBe(201);
  const id = r.json().id as string;
  if (withOptIn) await optIn(id);
  return id;
};
const invitesOf = () =>
  h.platform
    .select({ invite: appInvite, name: guardian.name, userId: guardian.userId })
    .from(appInvite)
    .innerJoin(guardian, eq(guardian.id, appInvite.guardianId))
    .where(eq(appInvite.schoolId, admin.schoolId))
    .orderBy(guardian.name);
const inviteMessages = () =>
  h.platform
    .select()
    .from(message)
    .where(and(eq(message.schoolId, admin.schoolId), eq(message.purpose, 'app_invite')));
const run = (day: string) => queueInvites(h.platform, day, LINKS, admin.schoolId);

beforeAll(async () => {
  pinToday(TODAY);
  h = await startHarness();
  // A Free school: invitations go on every plan.
  [admin] = (await seedSchool(h.platform, [['admin']])).members as [Auth];
  const yearId = (await call(admin, 'POST', '/academic-years', { startYear: 2030 })).json().id;
  classId = (await call(admin, 'POST', '/classes', { names: ['3'] })).json()[0].id;
  sectionId = (
    await call(admin, 'POST', '/sections', { academicYearId: yearId, classId, name: 'A' })
  ).json().id;
  await addStudent('Lata');
});

afterAll(async () => {
  pinToday(null);
  await h.close();
});

describe('app install invitations (FR-NOT-11)', () => {
  it('invites both parents on WhatsApp at Attloc’s cost, then reminds after 3, 7 and 14 days', async () => {
    expect(await run(TODAY)).toBe(2);
    expect(await run(TODAY)).toBe(0);
    const msgs = await inviteMessages();
    expect(msgs).toHaveLength(2);
    expect(msgs[0]).toMatchObject({ channel: 'whatsapp', paidBy: 'attloc', status: 'queued' });
    expect(msgs[0]!.body).toContain('Lata');
    expect(msgs[0]!.body).toContain('https://example.test/stop?t=');

    // Sent although the school is on Free and has no credits.
    await sendQueuedPaid(h.platform, logProviders(), { today: TODAY });
    expect((await inviteMessages()).map((m) => [m.status, m.credits])).toEqual([
      ['sent', 0],
      ['sent', 0],
    ]);

    expect(await run(addDays(TODAY, 2))).toBe(0);
    expect(await run(addDays(TODAY, 3))).toBe(2);
    expect(await run(addDays(TODAY, 10))).toBe(2);
    expect(await run(addDays(TODAY, 23))).toBe(0);
    expect(await run(addDays(TODAY, 24))).toBe(2);
    expect(await run(addDays(TODAY, 60))).toBe(0);
    const rows = await invitesOf();
    expect(rows.map((r) => [r.invite.status, r.invite.sentCount])).toEqual([
      ['exhausted', 4],
      ['exhausted', 4],
    ]);
    expect((await inviteMessages()).filter((m) => m.title.startsWith('Reminder'))).toHaveLength(6);
  });

  it('marks a parent joined once they sign in, and lets an Admin send one more', async () => {
    const [father, mother] = await invitesOf();
    await h.platform
      .update(schoolMembership)
      .set({ status: 'active' })
      .where(eq(schoolMembership.userId, father!.userId!));
    const list = (await call(admin, 'GET', '/parent-invites')).json();
    expect(list.counts).toMatchObject({ joined: 1, exhausted: 1 });
    expect(list.people.map((p: { name: string }) => p.name)).toEqual(['Lata mother']);

    const again = await call(admin, 'POST', '/parent-invites/send', {
      ids: [mother!.invite.id, father!.invite.id],
    });
    expect(again.json()).toEqual({ sent: 1 });
    const [, m2] = await invitesOf();
    expect(m2!.invite).toMatchObject({ status: 'exhausted', sentCount: 4 });
  });

  it('holds invitations when the school chooses, and sends them from Settings', async () => {
    const settings = (await call(admin, 'GET', '/message-settings')).json();
    const saved = await call(admin, 'PUT', '/message-settings', {
      ...settings,
      inviteOnAddStudent: false,
    });
    expect(saved.statusCode).toBe(200);
    await addStudent('Mohan');
    expect(await run(TODAY)).toBe(0);
    const held = (await invitesOf()).filter((r) => r.invite.status === 'held');
    expect(held.map((r) => r.name)).toEqual(['Mohan father', 'Mohan mother']);

    const sent = await call(admin, 'POST', '/parent-invites/send', {
      ids: [held[0]!.invite.id],
    });
    expect(sent.json()).toEqual({ sent: 1 });
    expect((await call(admin, 'GET', '/parent-invites')).json().counts.held).toBe(1);
  });

  it('stops invitations from the link in the message, without signing in', async () => {
    const row = (await invitesOf()).find((r) => r.name === 'Mohan father')!;
    const queued = (await inviteMessages()).filter(
      (m) => m.guardianId === row.invite.guardianId && m.status === 'queued',
    );
    expect(queued).toHaveLength(1);
    const r = await call(null, 'POST', '/public/invites/stop', { token: row.invite.stopToken });
    expect(r.statusCode).toBe(200);
    const [msg] = await h.platform.select().from(message).where(eq(message.id, queued[0]!.id));
    expect(msg).toMatchObject({ status: 'skipped', error: 'opted_out' });
    const after = (await invitesOf()).find((x) => x.name === 'Mohan father')!;
    expect(after.invite.status).toBe('opted_out');
    // Opted-out parents are never sent another, even by an Admin.
    const again = await call(admin, 'POST', '/parent-invites/send', { ids: [after.invite.id] });
    expect(again.statusCode).toBe(400);
    expect(
      (await call(null, 'POST', '/public/invites/stop', { token: 'not-a-real-token-xx' }))
        .statusCode,
    ).toBe(404);
  });

  it('sends nothing to parents with no WhatsApp opt-in', async () => {
    await addStudent('Ravi', false);
    await run(addDays(TODAY, 1));
    expect((await invitesOf()).filter((r) => r.name.startsWith('Ravi'))).toEqual([]);
    expect((await inviteMessages()).filter((m) => m.body.includes('Ravi'))).toEqual([]);
  });
});
