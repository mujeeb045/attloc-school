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
});

afterAll(async () => {
  await h.close();
});

const rows = [
  {
    row: 2,
    values: { name: 'Farida Begum', mobile: '9833300001', role: 'Teacher', jobTitle: 'PRT' },
  },
  {
    row: 3,
    values: {
      name: 'Sameer',
      mobile: '9833300002',
      role: 'Admin + Teacher',
      dateOfJoining: '01-06-2020',
    },
  },
  { row: 4, values: { name: 'Ramesh', jobTitle: 'Driver' } },
];

describe('staff import from Excel (CHG-06)', () => {
  it('checks rows: roles, mobiles, record-only staff, repeats', async () => {
    const res = await call(admin, 'POST', '/staff/import/check', {
      rows: [
        ...rows,
        { row: 5, values: { name: 'Lata', role: 'Peon' } },
        { row: 6, values: { name: 'Uma', role: 'teacher' } },
        { row: 7, values: { name: 'Farida B', mobile: '9833300001' } },
      ],
    });
    expect(res.json()).toMatchObject({
      total: 6,
      valid: 3,
      withLogin: 2,
      errors: [
        { row: 5, messages: ['Role "Peon" is not Admin, Accountant or Teacher'] },
        { row: 6, messages: ['A mobile number is needed for anyone who signs in'] },
        { row: 7, messages: ['9833300001 is in the file twice'] },
      ],
    });
  });

  it('is for Admins only', async () => {
    expect((await call(accountant, 'POST', '/staff/import/check', { rows })).statusCode).toBe(403);
  });

  it('imports all rows, with logins invited for those who sign in', async () => {
    const res = await call(admin, 'POST', '/staff/import', { rows });
    expect(res.json()).toMatchObject({ imported: 3 });
    const list = (await call(admin, 'GET', '/staff')).json();
    expect(list).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'Farida Begum',
          roles: ['teacher'],
          loginStatus: 'invited',
        }),
        expect.objectContaining({
          name: 'Sameer',
          roles: ['admin', 'teacher'],
          dateOfJoining: '2020-06-01',
        }),
        expect.objectContaining({ name: 'Ramesh', jobTitle: 'Driver', roles: null }),
      ]),
    );
    const again = await call(admin, 'POST', '/staff/import/check', { rows: [rows[0]] });
    expect(again.json().errors[0].messages).toEqual(['9833300001 is already on the staff list']);
  });
});
