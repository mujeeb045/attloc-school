import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Auth } from '../src/auth.js';
import { as, seedSchool, startHarness, type Harness } from './harness.js';

let h: Harness;
let admin: Auth;
let accountant: Auth;

const call = (auth: Auth, method: string, url: string, payload?: object) =>
  h.app.inject({
    method: method as 'GET',
    url: `/v1${url}`,
    headers: as(auth),
    ...(payload ? { payload } : {}),
  });

beforeAll(async () => {
  h = await startHarness();
  [admin, accountant] = (await seedSchool(h.platform, [['admin'], ['accountant']])).members as [
    Auth,
    Auth,
  ];
  const year = (await call(admin, 'POST', '/academic-years', { startYear: 2026 })).json();
  const [, c5] = (await call(admin, 'POST', '/classes', { names: ['LKG', '5'] })).json();
  await call(admin, 'POST', '/sections', { academicYearId: year.id, classId: c5.id, name: 'A' });
});

afterAll(async () => {
  await h.close();
});

const rows = [
  {
    row: 2,
    values: {
      admissionNo: '501',
      fullName: 'Aarav Kumar Sharma',
      dob: '02-06-2016',
      gender: 'M',
      className: 'Class 5',
      sectionName: 'a',
      fatherName: 'Rohit Sharma',
      fatherMobile: '98111 22201',
      motherMobile: '9811122202',
      bloodGroup: 'b +ve',
    },
  },
  {
    row: 3,
    values: {
      fullName: 'Diya Sharma',
      gender: 'Girl',
      className: '5th',
      fatherName: 'Rohit Sharma',
      fatherMobile: '9811122201',
    },
  },
  {
    row: 4,
    values: { fullName: 'Kabir', className: 'UKG', sectionName: 'B', fatherMobile: '9811122203' },
  },
];

describe('student import from Excel (FR-STU-03)', () => {
  it('checks a file: exact and near-match classes, missing classes, bad rows', async () => {
    const res = await call(accountant, 'POST', '/students/import/check', {
      rows: [...rows, { row: 5, values: { fullName: 'X', className: '5', dob: '31-02-2016' } }],
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.classes).toEqual([
      { name: 'Class 5', status: 'found' },
      { name: '5th', status: 'suggested', suggestion: { id: expect.any(String), name: '5' } },
      { name: 'UKG', status: 'new' },
      { name: '5', status: 'found' },
    ]);
    expect(body.errors).toEqual([
      { row: 4, messages: ['Class "UKG" is not set up'] },
      {
        row: 5,
        messages: [
          'Date of birth "31-02-2016" is not a date (use DD-MM-YYYY)',
          'No parent mobile number',
        ],
      },
    ]);
  });

  it('saves nothing while any row has a problem', async () => {
    const res = await call(admin, 'POST', '/students/import', { rows });
    expect(res.json()).toMatchObject({ imported: 0, errorCount: 1 });
    expect((await call(admin, 'GET', '/students?status=all')).json().total).toBe(0);
  });

  it('only lets an Admin add missing classes', async () => {
    const res = await call(accountant, 'POST', '/students/import', { rows, createMissing: true });
    expect(res.statusCode).toBe(403);
  });

  it('imports all rows once the school accepts the suggestion and adds missing classes', async () => {
    const check = (await call(admin, 'POST', '/students/import/check', { rows })).json();
    const suggestion = check.classes.find((c: { name: string }) => c.name === '5th').suggestion;
    const res = await call(admin, 'POST', '/students/import', {
      rows,
      classChoices: { '5th': suggestion.id },
      createMissing: true,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      imported: 3,
      newSections: [{ className: 'UKG', sectionName: 'B' }],
    });

    const list = (await call(admin, 'GET', '/students')).json();
    expect(
      list.students.map((s: { firstName: string; className: string; sectionName: string }) =>
        [s.firstName, s.className, s.sectionName].join(' '),
      ),
    ).toEqual(['Aarav 5 A', 'Diya 5 ', 'Kabir UKG B']);
    const aarav = (await call(admin, 'GET', `/students/${list.students[0].id}`)).json();
    expect(aarav).toMatchObject({
      admissionNo: '501',
      lastName: 'Kumar Sharma',
      dob: '2016-06-02',
      gender: 'male',
      sensitive: { bloodGroup: 'B+' },
    });
    expect(aarav.guardians.map((g: { name: string }) => g.name)).toEqual([
      'Rohit Sharma',
      'Mother of Aarav',
    ]);
    // Siblings share the father; numbers continue after 501.
    const diya = (await call(admin, 'GET', `/students/${list.students[1].id}`)).json();
    expect(diya.admissionNo).toBe('502');
    expect(diya.guardians[0].id).toBe(aarav.guardians[0].id);
  });

  it('refuses admission numbers already in use', async () => {
    const res = await call(admin, 'POST', '/students/import/check', { rows: [rows[0]] });
    expect(res.json().errors[0].messages).toContain('Admission no. 501 is already used');
  });
});
