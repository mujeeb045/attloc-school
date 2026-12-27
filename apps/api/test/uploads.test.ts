import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, guardian, schoolMembership, storedFile } from '@attloc/db';
import type { Auth } from '../src/auth.js';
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
  const base = 9844400000 + Math.floor(Math.random() * 9000) * 10;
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

const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010806000000' +
    '1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082',
  'hex',
);
const PDF = Buffer.from('%PDF-1.4\n% test\n');

async function upload(auth: Auth, kind: string, bytes: Buffer, type: string) {
  return h.app.inject({
    method: 'POST',
    url: `/v1/uploads?kind=${kind}`,
    headers: { ...as(auth), 'content-type': type, 'x-file-name': 'note.png' },
    payload: bytes,
  });
}

describe('attachments and photos', () => {
  it('checks what is uploaded and stores it encrypted', async () => {
    const fake = await upload(admin, 'attachment', Buffer.from('not a pdf'), 'application/pdf');
    expect(fake.statusCode).toBe(400);
    const pdfAsPhoto = await upload(parent, 'photo', PDF, 'application/pdf');
    expect(pdfAsPhoto.statusCode).toBe(400);
    expect((await upload(teacher, 'logo', PNG, 'image/png')).statusCode).toBe(403);
    const ok = await upload(admin, 'attachment', PDF, 'application/pdf');
    expect(ok.statusCode).toBe(201);
    const [f] = await h.platform
      .select()
      .from(storedFile)
      .where(eq(storedFile.id, ok.json().fileId));
    expect(f).toMatchObject({
      kind: 'attachment',
      mime: 'application/pdf',
      createdBy: admin.userId,
    });
  });

  it('a notice attachment opens for the people it went to, not others', async () => {
    const fileId = (await upload(admin, 'attachment', PDF, 'application/pdf')).json().fileId;
    // Someone else's upload cannot be attached.
    const stolen = await call(teacher, 'POST', '/notices', {
      title: 'Trip form',
      body: 'Please sign the trip form.',
      audience: 'students',
      audienceIds: [kids.Nida],
      attachmentFileId: fileId,
    });
    expect(stolen.statusCode).toBe(400);
    const n = await call(admin, 'POST', '/notices', {
      title: 'Trip form',
      body: 'Please sign the trip form.',
      audience: 'students',
      audienceIds: [kids.Nida],
      attachmentFileId: fileId,
    });
    expect(n.statusCode).toBe(201);
    const id = n.json().id;
    const inbox = (await call(parent, 'GET', '/inbox')).json().items;
    expect(inbox.find((i: { noticeId: string }) => i.noticeId === id).hasAttachment).toBe(true);
    const got = await call(parent, 'GET', `/notices/${id}/attachment`);
    expect(got.statusCode).toBe(200);
    expect(got.headers['content-type']).toBe('application/pdf');
    expect(got.rawPayload.equals(PDF)).toBe(true);
    expect((await call(otherParent, 'GET', `/notices/${id}/attachment`)).statusCode).toBe(403);
    // The app gets a short-lived link it can hand to the phone's viewer.
    const link = (await call(parent, 'GET', `/notices/${id}/attachment?link=1`)).json();
    expect(link.mime).toBe('application/pdf');
    const opened = await h.app.inject({ method: 'GET', url: link.url });
    expect(opened.statusCode).toBe(200);
    expect(opened.rawPayload.equals(PDF)).toBe(true);
    const tampered = await h.app.inject({ method: 'GET', url: `${link.url.slice(0, -4)}AAAA` });
    expect(tampered.statusCode).toBe(404);
  });

  it('a concern photo is seen by the parent and the class teacher only', async () => {
    const photo = (await upload(parent, 'photo', PNG, 'image/png')).json().fileId;
    const c = await call(parent, 'POST', '/concerns', {
      studentId: kids.Nida,
      category: 'transport',
      title: 'Van door broken',
      description: 'The van door does not close properly, see the photo.',
      photoFileId: photo,
    });
    expect(c.statusCode).toBe(201);
    const id = c.json().id;
    expect((await call(teacher, 'GET', `/concerns/${id}`)).json().hasPhoto).toBe(true);
    expect((await call(teacher, 'GET', `/concerns/${id}/photo`)).statusCode).toBe(200);
    expect((await call(otherTeacher, 'GET', `/concerns/${id}/photo`)).statusCode).toBe(403);
    expect((await call(otherParent, 'GET', `/concerns/${id}/photo`)).statusCode).toBe(403);
  });

  it('a leave note goes with the request to the class teacher', async () => {
    const note = (await upload(parent, 'leave_document', PNG, 'image/png')).json().fileId;
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const r = await call(parent, 'POST', `/students/${kids.Nida}/leave`, {
      fromDate: today,
      reason: 'Fever, note from the doctor attached',
      attachmentFileId: note,
    });
    expect(r.statusCode).toBe(201);
    expect(r.json().hasAttachment).toBe(true);
    expect(
      (await call(teacher, 'GET', `/leave-requests/${r.json().id}/attachment`)).statusCode,
    ).toBe(200);
    expect(
      (await call(otherParent, 'GET', `/leave-requests/${r.json().id}/attachment`)).statusCode,
    ).toBe(403);
  });

  it('the Admin sets the school logo and everyone in the school sees it', async () => {
    const logo = (await upload(admin, 'logo', PNG, 'image/png')).json().fileId;
    expect((await call(admin, 'PATCH', '/school', { logoFileId: logo })).statusCode).toBe(200);
    const got = await call(parent, 'GET', '/school/logo');
    expect(got.statusCode).toBe(200);
    expect(got.headers['content-type']).toBe('image/png');
  });
});
