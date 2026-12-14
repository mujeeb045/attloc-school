import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { parseSections } from './pages/Setup';
import { SessionProvider } from './session';

type Handler = (body: unknown) => { status?: number; body: unknown };

/** A fake API: each test lists the answers for "METHOD /path". */
function mockApi(routes: Record<string, Handler>) {
  const calls: { key: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const key = `${init.method} ${url.replace('/api', '').split('?')[0]}`;
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ key, body });
      const handler = routes[key];
      const res = handler
        ? handler(body)
        : { status: 404, body: { error: 'not_found', message: 'nope' } };
      return new Response(JSON.stringify(res.body), { status: res.status ?? 200 });
    }),
  );
  return calls;
}

function renderApp(path = '/') {
  render(
    <MemoryRouter initialEntries={[path]}>
      <SessionProvider>
        <App />
      </SessionProvider>
    </MemoryRouter>,
  );
}

const me = {
  user: { id: 'u1', mobile: '9876543210', displayName: 'Ayesha', credentialKind: 'pin' },
  memberships: [
    { membershipId: 'm1', schoolId: 's1', schoolName: 'Al Fatima School', roles: ['admin'] },
  ],
  currentSchoolId: 's1',
};

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('sign-in', () => {
  it('takes a first-time user through OTP and a new PIN to the home page', async () => {
    let signedIn = false;
    const calls = mockApi({
      'GET /v1/me': () =>
        signedIn ? { body: me } : { status: 401, body: { error: 'not_signed_in' } },
      'POST /v1/auth/start': () => ({
        body: { next: 'otp', challengeId: 'c1', expiresInSeconds: 300 },
      }),
      'POST /v1/auth/otp/verify': () => ({
        body: { next: 'set_credential', credentialToken: 't'.repeat(43) },
      }),
      'POST /v1/auth/credential': () => {
        signedIn = true;
        return { body: { signedIn: true } };
      },
    });
    const user = userEvent.setup();
    renderApp();

    await user.type(await screen.findByLabelText('Mobile number'), '9876543210');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.type(await screen.findByLabelText('SMS code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Check code' }));

    await user.type(await screen.findByLabelText('PIN'), '482915');
    await user.type(screen.getByLabelText('Type it again'), '482915');
    await user.click(screen.getByRole('button', { name: 'Save and sign in' }));

    expect(await screen.findByRole('heading', { name: 'Welcome, Ayesha' })).toBeDefined();
    const start = calls.find((c) => c.key === 'POST /v1/auth/start')!;
    expect(start.body).toMatchObject({ mobile: '9876543210', platform: 'web' });
    expect((start.body as { deviceId: string }).deviceId).toMatch(/^web-/);
    expect(localStorage.getItem('attloc.schoolId')).toBe('s1');
  });

  it('asks a returning user for the PIN and shows the server’s message when it is wrong', async () => {
    mockApi({
      'GET /v1/me': () => ({ status: 401, body: { error: 'not_signed_in' } }),
      'POST /v1/auth/start': () => ({ body: { next: 'pin' } }),
      'POST /v1/auth/sign-in': () => ({
        status: 423,
        body: {
          error: 'locked',
          message: 'Too many wrong tries. Try again in 15 minutes, or use Forgot PIN.',
        },
      }),
    });
    const user = userEvent.setup();
    renderApp();
    await user.type(await screen.findByLabelText('Mobile number'), '9876543210');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.type(await screen.findByLabelText('6-digit PIN'), '000111');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/15 minutes/);
  });

  it('stops a PIN mismatch before calling the server', async () => {
    const calls = mockApi({
      'GET /v1/me': () => ({ status: 401, body: {} }),
      'POST /v1/auth/start': () => ({
        body: { next: 'otp', challengeId: 'c1', expiresInSeconds: 300 },
      }),
      'POST /v1/auth/otp/verify': () => ({
        body: { next: 'set_credential', credentialToken: 'x'.repeat(43) },
      }),
    });
    const user = userEvent.setup();
    renderApp();
    await user.type(await screen.findByLabelText('Mobile number'), '9876543210');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.type(await screen.findByLabelText('SMS code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Check code' }));
    await user.type(await screen.findByLabelText('PIN'), '482915');
    await user.type(screen.getByLabelText('Type it again'), '482916');
    await user.click(screen.getByRole('button', { name: 'Save and sign in' }));
    expect((await screen.findByRole('alert')).textContent).toBe('The two PINs do not match.');
    expect(calls.some((c) => c.key === 'POST /v1/auth/credential')).toBe(false);
  });
});

describe('setup', () => {
  it('creates the ticked classes and their sections for the current year', async () => {
    const calls = mockApi({
      'GET /v1/me': () => ({ body: me }),
      'GET /v1/academic-years': () => ({
        body: [
          {
            id: 'y1',
            label: '2027-28',
            startsOn: '2027-04-01',
            endsOn: '2028-03-31',
            isCurrent: true,
            saturdayRule: 'all_working',
            schoolStartTime: null,
            lateAfterMinutes: 10,
            status: 'current',
          },
        ],
      }),
      'GET /v1/classes': () => ({ body: [] }),
      'GET /v1/sections': () => ({ body: [] }),
      'POST /v1/classes': (b) => ({
        status: 201,
        body: (b as { names: string[] }).names.map((n, i) => ({
          id: `c${i}`,
          name: n,
          sortOrder: i,
          status: 'active',
        })),
      }),
      'POST /v1/sections': () => ({ status: 201, body: {} }),
    });
    const user = userEvent.setup();
    renderApp('/setup/classes');

    await user.click(await screen.findByLabelText('Offer LKG'));
    await user.click(screen.getByLabelText('Offer 1'));
    const sections = screen.getByLabelText('Sections of 1');
    await user.clear(sections);
    await user.type(sections, 'A-C');
    await user.click(screen.getByRole('button', { name: 'Save and finish' }));

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Welcome, Ayesha' })).toBeDefined(),
    );
    expect(calls.find((c) => c.key === 'POST /v1/classes')!.body).toEqual({ names: ['LKG', '1'] });
    const made = calls.filter((c) => c.key === 'POST /v1/sections').map((c) => c.body);
    expect(made).toEqual([
      { academicYearId: 'y1', classId: 'c0', name: 'A' },
      { academicYearId: 'y1', classId: 'c1', name: 'A' },
      { academicYearId: 'y1', classId: 'c1', name: 'B' },
      { academicYearId: 'y1', classId: 'c1', name: 'C' },
    ]);
  });
});

describe('parseSections', () => {
  it.each([
    ['A, B', ['A', 'B']],
    ['a-d', ['A', 'B', 'C', 'D']],
    ['3', ['A', 'B', 'C']],
    ['A B A', ['A', 'B']],
    ['', []],
  ])('%j → %j', (input, expected) => {
    expect(parseSections(input)).toEqual(expected);
  });
});

describe('staff page', () => {
  it('adds a teacher and shows them as not signed in yet', async () => {
    let staff: Record<string, unknown>[] = [
      {
        id: 'st1',
        name: 'Ayesha',
        mobile: '9876543210',
        jobTitle: 'Principal',
        status: 'active',
        roles: ['admin'],
        canApproveAdmissions: true,
        loginStatus: 'active',
      },
    ];
    const calls = mockApi({
      'GET /v1/me': () => ({ body: me }),
      'GET /v1/staff': () => ({ body: staff }),
      'POST /v1/staff': (b) => {
        const body = b as { name: string; mobile: string; roles: string[] };
        staff = [
          ...staff,
          {
            id: 'st2',
            name: body.name,
            mobile: body.mobile,
            jobTitle: null,
            status: 'active',
            roles: body.roles,
            canApproveAdmissions: false,
            loginStatus: 'invited',
          },
        ];
        return { status: 201, body: staff[1] };
      },
    });
    const user = userEvent.setup();
    renderApp('/settings/staff');
    expect(await screen.findByText('Admin · approves admissions')).toBeDefined();
    await user.type(screen.getByLabelText('Name'), 'Farida Begum');
    await user.type(screen.getByLabelText('Mobile'), '9100000001');
    await user.click(screen.getByRole('button', { name: 'Add staff member' }));
    expect(await screen.findByText('Teacher · not signed in yet')).toBeDefined();
    expect(calls.find((c) => c.key === 'POST /v1/staff')!.body).toEqual({
      name: 'Farida Begum',
      mobile: '9100000001',
      roles: ['teacher'],
      canApproveAdmissions: false,
    });
  });
});
