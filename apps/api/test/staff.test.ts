import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, schoolMembership, staffMember } from '@attloc/db';
import type { Auth } from '../src/auth.js';
import { as, seedSchool, startHarness, type Harness } from './harness.js';

let h: Harness;
let admin: Auth;
let accountant: Auth;
let other: Auth;

beforeAll(async () => {
  h = await startHarness();
  const s = await seedSchool(h.platform, [['admin'], ['accountant']]);
  [admin, accountant] = s.members as [Auth, Auth];
  // The seeded Admin is on the staff list, as registration does.
  await h.platform.insert(staffMember).values({
    schoolId: admin.schoolId,
    userId: admin.userId,
    membershipId: admin.membershipId,
    name: 'Principal',
  });
  other = (await seedSchool(h.platform, [['admin']])).members[0]!;
});

afterAll(async () => {
  await h.close();
});

const call = (auth: Auth, method: string, url: string, payload?: object) =>
  h.app.inject({
    method: method as 'GET',
    url: `/v1${url}`,
    headers: as(auth),
    ...(payload ? { payload } : {}),
  });

describe('staff list (FR-ACC-05, CHG-06)', () => {
  let teacherId: string;

  it('invites a teacher by mobile; they appear as invited until first sign-in', async () => {
    const res = await call(admin, 'POST', '/staff', {
      name: 'Farida Begum',
      mobile: '+91 91000 00001',
      jobTitle: 'Class teacher',
      roles: ['teacher'],
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      name: 'Farida Begum',
      mobile: '9100000001',
      roles: ['teacher'],
      loginStatus: 'invited',
      status: 'active',
    });
    teacherId = res.json().id;

    const teachers = (await call(admin, 'GET', '/staff/teachers')).json();
    expect(teachers.map((t: { name: string }) => t.name)).toEqual(['Farida Begum']);
  });

  it('keeps record-only staff with no login', async () => {
    const res = await call(admin, 'POST', '/staff', { name: 'Ramesh', jobTitle: 'Driver' });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ roles: null, membershipId: null, loginStatus: null });
  });

  it('needs a mobile for anyone who signs in, and refuses Admin plus Accountant', async () => {
    expect(
      (await call(admin, 'POST', '/staff', { name: 'X', roles: ['teacher'] })).statusCode,
    ).toBe(400);
    const both = await call(admin, 'POST', '/staff', {
      name: 'Y',
      mobile: '9100000009',
      roles: ['admin', 'accountant'],
    });
    expect(both.statusCode).toBe(400);
  });

  it('refuses the same person twice', async () => {
    const again = await call(admin, 'POST', '/staff', {
      name: 'Farida B',
      mobile: '9100000001',
      roles: ['teacher'],
    });
    expect(again.statusCode).toBe(409);
  });

  it('lets one person be Admin and Teacher, with approve-admissions only for Admins', async () => {
    const bad = await call(admin, 'PATCH', `/staff/${teacherId}`, { canApproveAdmissions: true });
    expect(bad.statusCode).toBe(400);
    const ok = await call(admin, 'PATCH', `/staff/${teacherId}`, {
      roles: ['admin', 'teacher'],
      canApproveAdmissions: true,
    });
    expect(ok.json()).toMatchObject({ roles: ['admin', 'teacher'], canApproveAdmissions: true });
  });

  it('keeps at least one Admin and stops self-deactivation', async () => {
    const list = (await call(admin, 'GET', '/staff')).json();
    const me = list.find((s: { membershipId: string }) => s.membershipId === admin.membershipId);
    expect((await call(admin, 'POST', `/staff/${me.id}/deactivate`)).statusCode).toBe(400);

    // Farida is the other Admin now; removing her Admin role is fine while the Principal stays.
    const demote = await call(admin, 'PATCH', `/staff/${teacherId}`, { roles: ['teacher'] });
    expect(demote.json()).toMatchObject({ roles: ['teacher'], canApproveAdmissions: false });
    // But the Principal cannot drop their own Admin role when nobody else is Admin.
    expect((await call(admin, 'PATCH', `/staff/${me.id}`, { roles: ['teacher'] })).statusCode).toBe(
      409,
    );
  });

  it('deactivating ends their access to this school', async () => {
    const res = await call(admin, 'POST', `/staff/${teacherId}/deactivate`);
    expect(res.json()).toMatchObject({ status: 'deactivated', loginStatus: 'deactivated' });
    const [m] = await h.platform
      .select()
      .from(schoolMembership)
      .where(eq(schoolMembership.id, res.json().membershipId));
    expect(m!.status).toBe('deactivated');
    expect((await call(admin, 'GET', '/staff/teachers')).json()).toEqual([]);
  });

  it('lets an Accountant read the list but not change it, and hides it from other schools', async () => {
    expect((await call(accountant, 'GET', '/staff')).statusCode).toBe(200);
    expect((await call(accountant, 'POST', '/staff', { name: 'Z' })).statusCode).toBe(403);
    expect((await call(other, 'GET', '/staff')).json()).toEqual([]);
    expect((await call(other, 'POST', `/staff/${teacherId}/deactivate`)).statusCode).toBe(404);
  });
});
