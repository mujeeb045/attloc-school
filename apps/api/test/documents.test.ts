import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, auditLog, eq } from '@attloc/db';
import type { Auth } from '../src/auth.js';
import { as, seedSchool, startHarness, type Harness } from './harness.js';

let h: Harness;
let admin: Auth;
let accountant: Auth;
let teacher: Auth;
let studentId: string;

const call = (auth: Auth, method: string, url: string, payload?: object) =>
  h.app.inject({
    method: method as 'GET',
    url: `/v1${url}`,
    headers: as(auth),
    ...(payload ? { payload } : {}),
  });

const PNG = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from('scan')]);

const upload = (auth: Auth, typeId: string, body: Buffer, type = 'image/png') =>
  h.app.inject({
    method: 'PUT',
    url: `/v1/students/${studentId}/documents/${typeId}/file`,
    headers: {
      ...as(auth),
      'content-type': type,
      'x-file-name': encodeURIComponent('aadhaar card.png'),
    },
    payload: body,
  });

beforeAll(async () => {
  h = await startHarness();
  [admin, accountant, teacher] = (
    await seedSchool(h.platform, [['admin'], ['accountant'], ['teacher']])
  ).members as [Auth, Auth, Auth];
  await call(admin, 'POST', '/academic-years', { startYear: 2026 });
  const [cls] = (await call(admin, 'POST', '/classes', { names: ['1'] })).json();
  studentId = (
    await call(admin, 'POST', '/students', {
      firstName: 'Aarav',
      enrolment: { classId: cls.id },
      guardians: [{ relation: 'father', name: 'Rohit', mobile: '9855500001' }],
    })
  ).json().id;
});

afterAll(async () => {
  await h.close();
});

describe('admission documents (FR-STU-10, CHG-17)', () => {
  let types: { id: string; name: string; isSensitive: boolean }[];

  it('starts each school with a list of papers it can change', async () => {
    types = (await call(accountant, 'GET', '/document-types')).json();
    expect(types.map((t) => t.name)).toContain('Birth certificate');
    expect(types.find((t) => t.name === "Father's Aadhaar card")!.isSensitive).toBe(true);
    const added = await call(admin, 'POST', '/document-types', { name: 'Medical certificate' });
    expect(added.statusCode).toBe(201);
    expect((await call(accountant, 'POST', '/document-types', { name: 'X' })).statusCode).toBe(403);
  });

  it('ticks a paper as received', async () => {
    const birth = types.find((t) => t.name === 'Birth certificate')!;
    await call(accountant, 'PUT', `/students/${studentId}/documents/${birth.id}`, {
      received: true,
      receivedOn: '2026-06-10',
    });
    const list = (await call(accountant, 'GET', `/students/${studentId}/documents`)).json();
    expect(list.find((d: { name: string }) => d.name === 'Birth certificate')).toMatchObject({
      received: true,
      receivedOn: '2026-06-10',
      hasFile: false,
    });
  });

  it('stores a scan encrypted and lets only Admins open a sensitive one, logging each view', async () => {
    const aadhaar = types.find((t) => t.name === "Student's Aadhaar card")!;
    expect((await upload(accountant, aadhaar.id, PNG)).statusCode).toBe(200);

    const list = (await call(accountant, 'GET', `/students/${studentId}/documents`)).json();
    expect(list.find((d: { typeId: string }) => d.typeId === aadhaar.id)).toMatchObject({
      received: true,
      hasFile: true,
      canOpen: false,
      fileName: 'aadhaar card.png',
    });
    expect(
      (await call(accountant, 'GET', `/students/${studentId}/documents/${aadhaar.id}/file`))
        .statusCode,
    ).toBe(403);

    const open = await call(admin, 'GET', `/students/${studentId}/documents/${aadhaar.id}/file`);
    expect(open.statusCode).toBe(200);
    expect(open.headers['content-type']).toBe('image/png');
    expect(open.rawPayload.equals(PNG)).toBe(true);

    const views = await h.platform
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, studentId), eq(auditLog.action, 'view_document')));
    expect(views).toHaveLength(1);
  });

  it('refuses files that are not what they claim, and teachers', async () => {
    const birth = types.find((t) => t.name === 'Birth certificate')!;
    expect((await upload(admin, birth.id, Buffer.from('MZ not a png'))).statusCode).toBe(400);
    expect((await upload(admin, birth.id, PNG, 'text/html')).statusCode).toBe(415);
    expect((await upload(teacher, birth.id, PNG)).statusCode).toBe(403);
  });
});
