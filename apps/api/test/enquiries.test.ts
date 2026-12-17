import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, auditLog, enquiry, eq, purgeOldEnquiries, schoolMembership } from '@attloc/db';
import type { Auth } from '../src/auth.js';
import { as, seedSchool, startHarness, type Harness } from './harness.js';

let h: Harness;
let principal: Auth;
let admin: Auth;
let accountant: Auth;
let teacher: Auth;
let classId: string;

const call = (auth: Auth, method: string, url: string, payload?: object) =>
  h.app.inject({
    method: method as 'GET',
    url: `/v1${url}`,
    headers: as(auth),
    ...(payload ? { payload } : {}),
  });

beforeAll(async () => {
  h = await startHarness();
  [principal, admin, accountant, teacher] = (
    await seedSchool(h.platform, [['admin'], ['admin'], ['accountant'], ['teacher']])
  ).members as [Auth, Auth, Auth, Auth];
  await h.platform
    .update(schoolMembership)
    .set({ canApproveAdmissions: true })
    .where(eq(schoolMembership.id, principal.membershipId));
  await call(admin, 'POST', '/academic-years', { startYear: 2026 });
  classId = (await call(admin, 'POST', '/classes', { names: ['LKG'] })).json()[0].id;
});

afterAll(async () => {
  await h.close();
});

const newEnquiry = (over: object = {}) => ({
  parentName: 'Sana Khan',
  relation: 'mother',
  mobile: '9866600001',
  heardFrom: 'friend',
  consent: true,
  children: [{ name: 'Zoya Khan', dob: '2022-05-01', gender: 'female', classId }],
  ...over,
});

describe('admission enquiries (FR-STU-08, CHG-18)', () => {
  let enquiryId: string;
  let childId: string;

  it('records an enquiry with a number and sends it to the principal', async () => {
    const res = await call(accountant, 'POST', '/enquiries', newEnquiry());
    expect(res.statusCode).toBe(201);
    const body = res.json();
    enquiryId = body.id;
    childId = body.children[0].id;
    expect(body).toMatchObject({
      enquiryNo: 'ENQ-0001',
      status: 'with_principal',
      canDecide: false,
      children: [{ name: 'Zoya Khan', className: 'LKG', studentId: null }],
    });
    expect(body.events.map((e: { action: string }) => e.action)).toEqual(['created', 'sent']);
    const second = await call(accountant, 'POST', '/enquiries', newEnquiry({ send: false }));
    expect(second.json()).toMatchObject({ enquiryNo: 'ENQ-0002', status: 'new' });
  });

  it("needs the parent's consent and is for the office only", async () => {
    expect(
      (await call(accountant, 'POST', '/enquiries', newEnquiry({ consent: false }))).statusCode,
    ).toBe(400);
    expect((await call(teacher, 'GET', '/enquiries')).statusCode).toBe(403);
  });

  it('lets only an Admin with "approve admissions" decide', async () => {
    const no = await call(admin, 'POST', `/enquiries/${enquiryId}/decide`, {
      decision: 'approved',
    });
    expect(no.statusCode).toBe(403);
    const list = (await call(principal, 'GET', '/enquiries')).json();
    expect(list.canDecide).toBe(true);
    expect(list.enquiries[0]).toMatchObject({ enquiryNo: 'ENQ-0001', status: 'with_principal' });
  });

  it('refuses admission before approval', async () => {
    const res = await call(accountant, 'POST', '/students', {
      firstName: 'Zoya',
      enrolment: { classId },
      guardians: [{ relation: 'mother', name: 'Sana Khan', mobile: '9866600001' }],
      enquiryChildId: childId,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toBe('The principal has not approved this enquiry yet.');
    // Nothing was saved.
    expect((await call(admin, 'GET', '/students?status=all')).json().total).toBe(0);
  });

  it('asks for more information, then approves after it is sent again', async () => {
    const more = await call(principal, 'POST', `/enquiries/${enquiryId}/decide`, {
      decision: 'more_info',
      note: 'Please add the previous school',
    });
    expect(more.json().status).toBe('more_info');
    await call(accountant, 'PATCH', `/enquiries/${enquiryId}`, {
      children: [{ id: childId, name: 'Zoya Khan', classId, currentSchool: 'Little Stars' }],
    });
    await call(accountant, 'POST', `/enquiries/${enquiryId}/send`, {});
    const ok = await call(principal, 'POST', `/enquiries/${enquiryId}/decide`, {
      decision: 'approved',
    });
    expect(ok.json()).toMatchObject({ status: 'approved', canDecide: true });
  });

  it('admits from the approved enquiry in one step and closes it', async () => {
    const prefill = (await call(accountant, 'GET', `/enquiry-children/${childId}`)).json();
    expect(prefill).toMatchObject({ name: 'Zoya Khan', enquiry: { mobile: '9866600001' } });
    const res = await call(accountant, 'POST', '/students', {
      firstName: 'Zoya',
      lastName: 'Khan',
      enrolment: { classId },
      guardians: [{ relation: 'mother', name: 'Sana Khan', mobile: '9866600001' }],
      enquiryChildId: childId,
    });
    expect(res.statusCode).toBe(201);
    const e = (await call(accountant, 'GET', `/enquiries/${enquiryId}`)).json();
    expect(e.status).toBe('admitted');
    expect(e.children[0].studentId).toBe(res.json().id);
    expect(e.events.at(-1)).toMatchObject({ action: 'admitted' });
    expect(e.deleteAfter).toBeNull();
  });

  it('lets the office close an enquiry as not joining', async () => {
    const list = (await call(accountant, 'GET', '/enquiries')).json();
    const open = list.enquiries.find((x: { enquiryNo: string }) => x.enquiryNo === 'ENQ-0002');
    const res = await call(accountant, 'POST', `/enquiries/${open.id}/decide`, {
      decision: 'not_joining',
      note: 'Chose another school',
    });
    expect(res.json().status).toBe('not_joining');
    expect((await call(accountant, 'GET', '/enquiries')).json().enquiries).toHaveLength(0);
  });

  it('removes not-admitted enquiries 12 months after their last change, keeping admitted ones', async () => {
    await h.platform.update(enquiry).set({ deleteAfter: '2026-01-01' });
    const removed = await purgeOldEnquiries(h.platform, '2026-06-01');
    const left = await h.platform.select({ status: enquiry.status }).from(enquiry);
    expect(left.map((e) => e.status)).toEqual(['admitted']);
    expect(removed).toBeGreaterThan(0);
    const [row] = await h.platform
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, 'purge'), eq(auditLog.entity, 'enquiry')));
    expect(row!.changes).toMatchObject({ removed });
    expect(await purgeOldEnquiries(h.platform, '2026-06-01')).toBe(0);
  });
});
