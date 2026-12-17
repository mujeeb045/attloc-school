import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  and,
  auditLog,
  dataRequest,
  eq,
  guardian,
  message,
  runDueDeletions,
  school,
  schoolMembership,
  student,
  studentSensitive,
  MemoryFileStore,
} from '@attloc/db';
import type { Auth } from '../src/auth.js';
import { pinToday } from '../src/modules/fees/util.js';
import { as, seedSchool, startHarness, type Harness } from './harness.js';

let h: Harness;
let admin: Auth;
let accountant: Auth;
let mother: Auth;
const kids = {} as Record<'Isha' | 'Kabir' | 'Dev', string>;
let motherMobile = '';
let otherMobile = '';

const call = (auth: Auth, method: string, url: string, payload?: object) =>
  h.app.inject({
    method: method as 'GET',
    url: `/v1${url}`,
    headers: as(auth),
    ...(payload ? { payload } : {}),
  });

const TODAY = '2027-02-10';

beforeAll(async () => {
  pinToday(TODAY);
  h = await startHarness();
  [admin, accountant] = (await seedSchool(h.platform, [['admin'], ['accountant']])).members as [
    Auth,
    Auth,
  ];
  const year = (await call(admin, 'POST', '/academic-years', { startYear: 2026 })).json();
  const classId = (await call(admin, 'POST', '/classes', { names: ['4'] })).json()[0].id;
  const sectionId = (
    await call(admin, 'POST', '/sections', { academicYearId: year.id, classId, name: 'A' })
  ).json().id;
  const base = 9866600000 + Math.floor(Math.random() * 9000) * 10;
  motherMobile = String(base + 1);
  otherMobile = String(base + 2);
  for (const [name, mobile] of [
    ['Isha', motherMobile],
    ['Kabir', motherMobile],
    ['Dev', otherMobile],
  ] as const) {
    const r = await call(admin, 'POST', '/students', {
      firstName: name,
      lastName: 'Rao',
      dob: '2017-05-04',
      address: '12 Lake Road',
      admittedOn: '2026-06-01',
      enrolment: { classId, sectionId },
      guardians: [{ relation: 'mother', name: `Mother of ${name}`, mobile }],
      sensitive: { aadhaar: '234567890123', religion: 'Hindu' },
      health: name === 'Dev' ? 'Asthma: inhaler in bag' : undefined,
    });
    expect(r.statusCode).toBe(201);
    kids[name] = r.json().id;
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
    .where(and(eq(guardian.schoolId, admin.schoolId), eq(guardian.mobile, motherMobile)));
  mother = {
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

describe('school data export (FR-DAT-01)', () => {
  it('gives an Admin one Excel file with every kind of record, and logs it', async () => {
    expect((await call(accountant, 'POST', '/data/export', {})).statusCode).toBe(403);
    const r = await call(admin, 'POST', '/data/export', {});
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('spreadsheetml');
    expect(r.headers['content-disposition']).toMatch(
      /attachment; filename=".*-data-2027-02-10\.xlsx"/,
    );
    const path = '/tmp/attloc-export-test.xlsx';
    writeFileSync(path, r.rawPayload);
    // The zip lists every sheet; health notes and Aadhaar are not in it by default.
    const list = execFileSync('unzip', ['-l', path]).toString();
    expect(list).toContain('xl/worksheets/sheet12.xml');
    const students = execFileSync('unzip', ['-p', path, 'xl/worksheets/sheet2.xml']).toString();
    expect(students).toContain('Isha');
    expect(students).toContain('12 Lake Road');
    expect(students).not.toContain('Asthma');
    expect(students).not.toContain('234567890123');
    const book = execFileSync('unzip', ['-p', path, 'xl/workbook.xml']).toString();
    for (const n of ['Students', 'Parents', 'Fee dues', 'Ledger', 'Attendance marks', 'Staff']) {
      expect(book).toContain(`name="${n}"`);
    }

    const full = await call(admin, 'POST', '/data/export', {
      includeHealth: true,
      includeSensitiveIds: true,
    });
    writeFileSync(path, full.rawPayload);
    const withAll = execFileSync('unzip', ['-p', path, 'xl/worksheets/sheet2.xml']).toString();
    expect(withAll).toContain('Asthma: inhaler in bag');
    expect(withAll).toContain('234567890123');

    const log = (await call(admin, 'GET', '/data/exports')).json().exports;
    expect(log).toHaveLength(2);
    expect(log[0].includeHealth).toBe(true);
    const audits = await h.platform
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.schoolId, admin.schoolId), eq(auditLog.action, 'export')));
    expect(audits).toHaveLength(2);
  });
});

describe('parent data requests (FR-DAT-04)', () => {
  it('lets a parent ask about their own child only, once at a time', async () => {
    expect(
      (await call(mother, 'POST', '/parent/data-requests', { studentId: kids.Dev, kind: 'access' }))
        .statusCode,
    ).toBe(404);
    expect(
      (
        await call(mother, 'POST', '/parent/data-requests', {
          studentId: kids.Isha,
          kind: 'correction',
        })
      ).json().error,
    ).toBe('invalid');
    const r = await call(mother, 'POST', '/parent/data-requests', {
      studentId: kids.Isha,
      kind: 'correction',
      details: 'Date of birth should be 04-06-2017',
    });
    expect(r.statusCode).toBe(200);
    expect(r.json().dueOn).toBe('2027-03-12');
    expect(
      (
        await call(mother, 'POST', '/parent/data-requests', {
          studentId: kids.Isha,
          kind: 'correction',
          details: 'again',
        })
      ).json().error,
    ).toBe('already_open');

    const list = (await call(admin, 'GET', '/data/requests')).json().requests;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ kind: 'correction', studentName: 'Isha Rao', status: 'open' });
    expect(list[0].parentName).toBe('Mother of Isha');

    const done = await call(admin, 'POST', `/data/requests/${list[0].id}/done`, {
      response: 'Corrected the date of birth.',
    });
    expect(done.json().status).toBe('done');
    const mine = (await call(mother, 'GET', '/parent/data-requests')).json().requests;
    expect(mine[0]).toMatchObject({ status: 'done', response: 'Corrected the date of birth.' });
  });

  it('erases a child only after they leave, keeping fee records, and the parent with no other child', async () => {
    const req = (
      await call(mother, 'POST', '/parent/data-requests', { studentId: kids.Isha, kind: 'erasure' })
    ).json();
    expect(
      (await call(admin, 'POST', `/data/requests/${req.id}/done`, { response: 'x' })).statusCode,
    ).toBe(400);
    const early = await call(admin, 'POST', `/data/requests/${req.id}/erase`, {
      admissionNo: 'x',
    });
    expect(early.json().error).toBe('still_studying');

    await call(admin, 'POST', `/students/${kids.Isha}/status`, {
      status: 'left',
      leftOn: TODAY,
      leftReason: 'Moved to Pune',
    });
    const [isha] = await h.platform.select().from(student).where(eq(student.id, kids.Isha));
    expect(
      (await call(admin, 'POST', `/data/requests/${req.id}/erase`, { admissionNo: 'wrong' }))
        .statusCode,
    ).toBe(400);
    const erased = await call(admin, 'POST', `/data/requests/${req.id}/erase`, {
      admissionNo: isha!.admissionNo,
    });
    expect(erased.statusCode).toBe(200);
    expect(erased.json().status).toBe('done');
    expect(erased.json().erasedCounts.student).toBe(1);
    // Kabir still studies, so the shared mother record stays.
    expect(erased.json().erasedCounts.parents).toBe(0);

    const [after] = await h.platform.select().from(student).where(eq(student.id, kids.Isha));
    expect(after).toMatchObject({
      firstName: 'Erased record',
      lastName: null,
      dob: null,
      address: null,
      leftReason: null,
      admissionNo: isha!.admissionNo,
    });
    expect(after!.erasedAt).not.toBeNull();
    const [sens] = await h.platform
      .select()
      .from(studentSensitive)
      .where(eq(studentSensitive.studentId, kids.Isha));
    expect(sens).toMatchObject({ aadhaarEncrypted: null, religion: null });
    const [g] = await h.platform
      .select()
      .from(guardian)
      .where(and(eq(guardian.schoolId, admin.schoolId), eq(guardian.mobile, motherMobile)));
    expect(g!.erasedAt).toBeNull();
    // The log keeps counts only.
    const [a] = await h.platform
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, kids.Isha), eq(auditLog.action, 'delete_request')));
    expect(JSON.stringify(a!.changes)).not.toContain('Isha');
  });

  it('erases the parent too when no child of theirs is kept', async () => {
    await call(admin, 'POST', `/students/${kids.Dev}/status`, {
      status: 'transferred',
      leftOn: TODAY,
    });
    const rec = await call(admin, 'POST', '/data/requests', {
      studentId: kids.Dev,
      kind: 'erasure',
      details: 'Letter from parent dated 09-02-2027',
    });
    expect(rec.json().channel).toBe('office');
    const [dev] = await h.platform.select().from(student).where(eq(student.id, kids.Dev));
    const r = await call(admin, 'POST', `/data/requests/${rec.json().id}/erase`, {
      admissionNo: dev!.admissionNo,
    });
    expect(r.json().erasedCounts.parents).toBe(1);
    const [g] = await h.platform
      .select()
      .from(guardian)
      .where(and(eq(guardian.schoolId, admin.schoolId), eq(guardian.name, 'Erased record')));
    expect(g!.mobile).toMatch(/^erased-/);
    expect(g!.userId).toBeNull();
    const msgs = await h.platform.select().from(message).where(eq(message.guardianId, g!.id));
    for (const m of msgs) expect(m.body).toBe('Erased record');

    const decline = await call(mother, 'POST', '/parent/data-requests', {
      studentId: kids.Kabir,
      kind: 'erasure',
    });
    const d = await call(admin, 'POST', `/data/requests/${decline.json().id}/decline`, {
      response: 'Kabir still studies here; we will erase the record when he leaves.',
    });
    expect(d.json().status).toBe('declined');
  });
});

describe('school account deletion (FR-DAT-02)', () => {
  it('asks for the school name, can be cancelled, and erases after 7 days', async () => {
    const [s] = await h.platform.select().from(school).where(eq(school.id, admin.schoolId));
    expect((await call(admin, 'POST', '/data/deletion', { schoolName: 'Wrong' })).statusCode).toBe(
      400,
    );
    const r = await call(admin, 'POST', '/data/deletion', { schoolName: s!.name.toUpperCase() });
    expect(r.statusCode).toBe(200);
    expect(r.json().dueOn).toBe('2027-02-17');
    const [mid] = await h.platform.select().from(school).where(eq(school.id, admin.schoolId));
    expect(mid!.status).toBe('deletion_requested');
    // The school keeps working while it can still cancel.
    expect((await call(admin, 'GET', '/data/deletion')).json().request.status).toBe('open');

    expect((await call(admin, 'POST', '/data/deletion/cancel')).json().status).toBe('cancelled');
    const [back] = await h.platform.select().from(school).where(eq(school.id, admin.schoolId));
    expect(back!.status).toBe('active');

    await call(admin, 'POST', '/data/deletion', { schoolName: s!.name });
    const files = new MemoryFileStore();
    expect(await runDueDeletions(h.platform, '2027-02-17', files)).toBe(0);
    expect(await runDueDeletions(h.platform, '2027-02-18', files)).toBe(1);
    const [gone] = await h.platform.select().from(school).where(eq(school.id, admin.schoolId));
    expect(gone!.status).toBe('deleted');
    const left = await h.platform
      .select()
      .from(student)
      .where(and(eq(student.schoolId, admin.schoolId), eq(student.firstName, 'Kabir')));
    expect(left).toHaveLength(0);
    const members = await h.platform
      .select()
      .from(schoolMembership)
      .where(
        and(eq(schoolMembership.schoolId, admin.schoolId), eq(schoolMembership.status, 'active')),
      );
    expect(members).toHaveLength(0);
    const [req] = await h.platform
      .select()
      .from(dataRequest)
      .where(and(eq(dataRequest.schoolId, admin.schoolId), eq(dataRequest.kind, 'school_deletion')))
      .orderBy(dataRequest.createdAt);
    expect(req!.status).toBe('cancelled');
  });
});

describe('audit log (FR-ACC-08)', () => {
  it('is for Admins and lists who did what', async () => {
    // A fresh school: the one above is deleted.
    const [a2] = (await seedSchool(h.platform, [['admin']])).members as [Auth];
    await call(a2, 'POST', '/academic-years', { startYear: 2026 });
    await call(a2, 'POST', '/data/export', {});
    const r = await call(a2, 'GET', '/audit-log');
    expect(r.statusCode).toBe(200);
    const actions = r.json().entries.map((e: { action: string }) => e.action);
    expect(actions).toContain('export');
    expect(actions).toContain('create');
    const only = (await call(a2, 'GET', '/audit-log?action=export')).json().entries;
    expect(only.every((e: { action: string }) => e.action === 'export')).toBe(true);
    expect((await call(a2, 'GET', '/audit-log?from=2099-01-01')).json().entries).toHaveLength(0);
  });
});
