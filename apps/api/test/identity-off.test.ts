import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admissionDocumentType, and, eq, sql } from '@attloc/db';
import type { Auth } from '../src/auth.js';
import { hasIdentityNumber } from '../src/identity.js';
import { as, seedSchool, startHarness, type Harness } from './harness.js';

/*
 * Aadhaar and APAAR stay out until the legal check (the Al Fatima pilot letter, 28 Dec 2026).
 * Production starts with IDENTITY_NUMBERS=off; the other tests run with it on.
 */

let h: Harness;
let admin: Auth;
let classId: string;
let studentId: string;

const call = (method: string, url: string, payload?: object) =>
  h.app.inject({
    method: method as 'GET',
    url: `/v1${url}`,
    headers: as(admin),
    ...(payload ? { payload } : {}),
  });
const PNG = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from('scan')]);

beforeAll(async () => {
  h = await startHarness({ identityNumbers: false });
  [admin] = (await seedSchool(h.platform, [['admin']])).members as [Auth];
  await call('POST', '/academic-years', { startYear: 2026 });
  classId = (await call('POST', '/classes', { names: ['1'] })).json()[0].id;
});

afterAll(async () => {
  await h.close();
});

describe('Aadhaar and APAAR switched off', () => {
  it('spots a filled-in number anywhere in a body, and lets blanks through', () => {
    expect(hasIdentityNumber({ sensitive: { aadhaar: '234567890123' } })).toBe(true);
    expect(hasIdentityNumber({ guardians: [{ aadhaar: '234567890123' }] })).toBe(true);
    expect(hasIdentityNumber({ rows: [{ apaarId: 'A1' }] })).toBe(true);
    expect(hasIdentityNumber({ sensitive: { aadhaar: null, apaarId: ' ' } })).toBe(false);
    expect(hasIdentityNumber({ firstName: 'aadhaar' })).toBe(false);
  });

  it('refuses Aadhaar and APAAR on the student and parent forms and in imports', async () => {
    const base = {
      firstName: 'Aarav',
      enrolment: { classId },
      guardians: [{ relation: 'father', name: 'Rohit', mobile: '9856600001' }],
    };
    for (const body of [
      { ...base, sensitive: { aadhaar: '234567890123' } },
      { ...base, sensitive: { apaarId: '123456789012' } },
      { ...base, guardians: [{ ...base.guardians[0], aadhaar: '234567890123' }] },
    ]) {
      const r = await call('POST', '/students', body);
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toBe('identity_off');
    }
    const ok = await call('POST', '/students', { ...base, sensitive: { bloodGroup: 'O+' } });
    expect(ok.statusCode).toBe(201);
    studentId = ok.json().id;
    const imp = await call('POST', '/students/import/check', {
      rows: [{ fullName: 'Ravi', className: '1', aadhaar: '234567890123' }],
    });
    expect(imp.json().error).toBe('identity_off');
  });

  it('hides Aadhaar card papers and refuses their scans', async () => {
    const types = (await call('GET', '/document-types')).json() as { id: string; name: string }[];
    expect(types.map((t) => t.name)).toContain('Birth certificate');
    expect(types.some((t) => /aadhaar/i.test(t.name))).toBe(false);
    const list = (await call('GET', `/students/${studentId}/documents`)).json();
    expect(list.some((d: { name: string }) => /aadhaar/i.test(d.name))).toBe(false);
    expect((await call('POST', '/document-types', { name: 'Aadhaar copy' })).json().error).toBe(
      'identity_off',
    );

    const [hidden] = await h.platform
      .select({ id: admissionDocumentType.id })
      .from(admissionDocumentType)
      .where(
        and(
          eq(admissionDocumentType.schoolId, admin.schoolId),
          sql`${admissionDocumentType.name} like '%Aadhaar%'`,
        ),
      );
    const hiddenId = hidden!.id;
    const up = await h.app.inject({
      method: 'PUT',
      url: `/v1/students/${studentId}/documents/${hiddenId}/file`,
      headers: { ...as(admin), 'content-type': 'image/png' },
      payload: PNG,
    });
    expect(up.statusCode).toBe(400);
    expect(up.json().error).toBe('identity_off');
  });

  it('tells the apps the fields are off', async () => {
    expect((await call('GET', '/me')).json().identityNumbers).toBe(false);
  });
});
