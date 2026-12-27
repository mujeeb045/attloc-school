import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  deviceSession,
  and,
  auditLog,
  eq,
  otpChallenge,
  school,
  schoolMembership,
  schoolSubscription,
  userAccount,
} from '@attloc/db';
import { SIGNUP_OTP_PER_HOUR } from '../src/modules/auth/service.js';
import { seedSchool, startHarness, type Harness } from './harness.js';

let h: Harness;

beforeAll(async () => {
  h = await startHarness({ realSignIn: true });
});

afterAll(async () => {
  await h.close();
});

const web = { platform: 'web', deviceId: 'browser-0001' } as const;
const phone = { platform: 'android', deviceId: 'phone-000001', deviceName: 'Redmi 12' } as const;
const PIN = '482915';
const SEC = 1000;
const MIN = 60 * SEC;

const post = (url: string, payload: object, headers: Record<string, string> = {}) =>
  h.app.inject({ method: 'POST', url: `/v1${url}`, payload, headers });
const get = (url: string, headers: Record<string, string> = {}) =>
  h.app.inject({ method: 'GET', url: `/v1${url}`, headers });

function cookieOf(res: { cookies: { name: string; value: string }[] }): Record<string, string> {
  const c = res.cookies.find((x) => x.name === 'attloc_session');
  if (!c) throw new Error('no session cookie');
  return { cookie: `attloc_session=${c.value}` };
}
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/** First sign-in on a device: OTP, then set a PIN. Returns the verify→credential responses. */
async function firstSignIn(mobile: string, device: typeof web | typeof phone, pin = PIN) {
  const start = await post('/auth/start', { mobile, ...device });
  expect(start.json()).toMatchObject({ next: 'otp' });
  const code = h.otp.sent.get(mobile)!;
  const verified = await post('/auth/otp/verify', {
    challengeId: start.json().challengeId,
    code,
    ...device,
  });
  expect(verified.json().next).toBe('set_credential');
  return post('/auth/credential', {
    credentialToken: verified.json().credentialToken,
    kind: 'pin',
    secret: pin,
    ...device,
  });
}

describe('first sign-in of an invited teacher', () => {
  it('asks for an OTP, then a PIN, and activates the membership', async () => {
    const { members, mobiles, school } = await seedSchool(h.platform, [['teacher']], {
      status: 'invited',
    });
    const mobile = mobiles[0]!;

    const start = await post('/auth/start', { mobile: `+91 ${mobile}`, ...web });
    expect(start.statusCode).toBe(200);
    expect(start.json()).toMatchObject({ next: 'otp', expiresInSeconds: 300 });
    const code = h.otp.sent.get(mobile)!;
    expect(code).toMatch(/^\d{6}$/);

    const wrong = await post('/auth/otp/verify', {
      challengeId: start.json().challengeId,
      code: code === '000000' ? '111111' : '000000',
      ...web,
    });
    expect(wrong.statusCode).toBe(400);

    const verified = await post('/auth/otp/verify', {
      challengeId: start.json().challengeId,
      code,
      ...web,
    });
    const { credentialToken } = verified.json();

    const weak = await post('/auth/credential', {
      credentialToken,
      kind: 'pin',
      secret: '123456',
      ...web,
    });
    expect(weak.statusCode).toBe(400);
    expect(weak.json().message).toMatch(/too easy/);

    const done = await post('/auth/credential', {
      credentialToken,
      kind: 'pin',
      secret: PIN,
      ...web,
    });
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({ signedIn: true });
    expect(done.json().token).toBeUndefined(); // web gets an httpOnly cookie only
    const c = done.cookies.find((x) => x.name === 'attloc_session')!;
    expect(c.httpOnly).toBe(true);
    expect(c.sameSite).toBe('Strict');

    const reused = await post('/auth/credential', {
      credentialToken,
      kind: 'pin',
      secret: PIN,
      ...web,
    });
    expect(reused.statusCode).toBe(400);

    const me = await get('/me', cookieOf(done));
    expect(me.json()).toMatchObject({
      user: { mobile, credentialKind: 'pin' },
      memberships: [{ schoolId: school.id, roles: ['teacher'] }],
      currentSchoolId: school.id,
    });
    const [m] = await h.platform
      .select()
      .from(schoolMembership)
      .where(eq(schoolMembership.id, members[0]!.membershipId));
    expect(m!.status).toBe('active');

    // The stored hash is Argon2id, never the PIN.
    const [u] = await h.platform.select().from(userAccount).where(eq(userAccount.mobile, mobile));
    expect(u!.credentialHash).toMatch(/^\$argon2id\$/);

    // The session opens school routes with the right role.
    expect((await get('/classes', cookieOf(done))).statusCode).toBe(200);
    expect(
      (
        await h.app.inject({
          method: 'PATCH',
          url: '/v1/school',
          payload: { name: 'X' },
          headers: cookieOf(done),
        })
      ).statusCode,
    ).toBe(403);
  });
});

describe('returning users', () => {
  let mobile: string;
  let userId: string;

  beforeAll(async () => {
    const s = await seedSchool(h.platform, [['admin']]);
    mobile = s.mobiles[0]!;
    userId = s.members[0]!.userId;
    expect((await firstSignIn(mobile, web)).statusCode).toBe(200);
    h.advance(31 * SEC);
  });

  it('asks a known device for the PIN, not an OTP', async () => {
    const before = h.otp.sent.get(mobile);
    const start = await post('/auth/start', { mobile, ...web });
    expect(start.json()).toEqual({ next: 'pin' });
    expect(h.otp.sent.get(mobile)).toBe(before);

    const ok = await post('/auth/sign-in', { mobile, secret: PIN, ...web });
    expect(ok.statusCode).toBe(200);
    expect((await get('/school', cookieOf(ok))).statusCode).toBe(200);
  });

  it('asks a new phone for an OTP, then signs straight in with a token for the app', async () => {
    const pinOnNewPhone = await post('/auth/sign-in', { mobile, secret: PIN, ...phone });
    expect(pinOnNewPhone.statusCode).toBe(401);

    const start = await post('/auth/start', { mobile, ...phone });
    expect(start.json().next).toBe('otp');
    const res = await post('/auth/otp/verify', {
      challengeId: start.json().challengeId,
      code: h.otp.sent.get(mobile),
      ...phone,
    });
    expect(res.statusCode).toBe(200);
    const { token } = res.json();
    expect(token).toBeTypeOf('string');
    expect((await get('/me', bearer(token))).json().user.mobile).toBe(mobile);
    h.advance(31 * SEC);
  });

  it('locks the account for 15 minutes after 5 wrong PINs', async () => {
    for (let i = 1; i <= 4; i++) {
      const r = await post('/auth/sign-in', { mobile, secret: '000111', ...web });
      expect(r.statusCode).toBe(401);
    }
    const fifth = await post('/auth/sign-in', { mobile, secret: '000111', ...web });
    expect(fifth.statusCode).toBe(423);
    expect(fifth.json().message).toMatch(/15 minutes/);

    const rightButLocked = await post('/auth/sign-in', { mobile, secret: PIN, ...web });
    expect(rightButLocked.statusCode).toBe(423);

    h.advance(16 * MIN);
    expect((await post('/auth/sign-in', { mobile, secret: PIN, ...web })).statusCode).toBe(200);

    const logged = await h.platform
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(and(eq(auditLog.actorUserId, userId), eq(auditLog.action, 'lockout')));
    expect(logged).toHaveLength(1);
  });

  it('saves the phone push token on its own session only', async () => {
    const b = await post('/auth/sign-in', { mobile, secret: PIN, ...phone });
    const token = b.json().token;
    const put = (body: object, headers: Record<string, string>) =>
      h.app.inject({ method: 'PUT', url: '/v1/auth/push-token', payload: body, headers });
    expect((await put({ token: 'fcm-token-abc123' }, bearer(token))).json()).toEqual({
      saved: true,
    });
    expect((await put({ token: 'x' }, bearer(token))).statusCode).toBe(400);
    expect((await put({ token: 'fcm-token-abc123' }, {})).statusCode).toBe(401);
    const rows = await h.platform
      .select({ token: deviceSession.pushToken })
      .from(deviceSession)
      .where(eq(deviceSession.pushToken, 'fcm-token-abc123'));
    expect(rows).toHaveLength(1);
    // Signed in again on the same phone: the token moves to the new session.
    const again = await post('/auth/sign-in', { mobile, secret: PIN, ...phone });
    await put({ token: 'fcm-token-abc123' }, bearer(again.json().token));
    const after = await h.platform
      .select({ id: deviceSession.id })
      .from(deviceSession)
      .where(eq(deviceSession.pushToken, 'fcm-token-abc123'));
    expect(after).toHaveLength(1);
    await put({ token: null }, bearer(again.json().token));
  });

  it('signs other devices out on request, keeping this one', async () => {
    const a = await post('/auth/sign-in', { mobile, secret: PIN, ...web });
    const start = await post('/auth/start', { mobile, ...phone });
    expect(start.json()).toEqual({ next: 'pin' }); // the phone is known now
    const b = await post('/auth/sign-in', { mobile, secret: PIN, ...phone });
    const phoneToken = b.json().token;
    expect((await get('/me', bearer(phoneToken))).statusCode).toBe(200);

    const out = await post('/auth/sign-out-others', {}, cookieOf(a));
    expect(out.json().signedOut).toBeGreaterThanOrEqual(1);
    expect((await get('/me', bearer(phoneToken))).statusCode).toBe(401);
    expect((await get('/me', cookieOf(a))).statusCode).toBe(200);

    // A device signed out from elsewhere must prove itself with an OTP again.
    expect((await post('/auth/start', { mobile, ...phone })).json().next).toBe('otp');
    h.advance(31 * SEC);
  });

  it('signs out this device', async () => {
    const a = await post('/auth/sign-in', { mobile, secret: PIN, ...web });
    expect((await post('/auth/sign-out', {}, cookieOf(a))).statusCode).toBe(200);
    expect((await get('/me', cookieOf(a))).statusCode).toBe(401);
    // Still a known device: next time is PIN only.
    expect((await post('/auth/start', { mobile, ...web })).json()).toEqual({ next: 'pin' });
  });

  it('resets a forgotten PIN by OTP and signs out every other device', async () => {
    const keep = await post('/auth/sign-in', { mobile, secret: PIN, ...web });
    const start = await post('/auth/forgot', { mobile, ...web });
    const verified = await post('/auth/otp/verify', {
      challengeId: start.json().challengeId,
      code: h.otp.sent.get(mobile),
      ...web,
    });
    const reset = await post('/auth/credential', {
      credentialToken: verified.json().credentialToken,
      kind: 'password',
      secret: 'school2027',
      ...web,
    });
    expect(reset.statusCode).toBe(200);
    expect((await get('/me', cookieOf(keep))).statusCode).toBe(401);
    expect((await post('/auth/sign-in', { mobile, secret: PIN, ...web })).statusCode).toBe(401);
    expect((await post('/auth/sign-in', { mobile, secret: 'school2027', ...web })).statusCode).toBe(
      200,
    );
    h.advance(31 * SEC);
  });

  it('changes the PIN when the current one is given', async () => {
    const s = await post('/auth/sign-in', { mobile, secret: 'school2027', ...web });
    const bad = await post(
      '/auth/change-credential',
      { current: 'nope12345', kind: 'pin', secret: PIN },
      cookieOf(s),
    );
    expect(bad.statusCode).toBe(401);
    const ok = await post(
      '/auth/change-credential',
      { current: 'school2027', kind: 'pin', secret: PIN },
      cookieOf(s),
    );
    expect(ok.statusCode).toBe(200);
    expect((await post('/auth/start', { mobile, ...web })).json()).toEqual({ next: 'pin' });
  });

  it('re-confirms the signed-in person with their PIN before paying', async () => {
    const s = await post('/auth/sign-in', { mobile, secret: PIN, ...web });
    expect((await post('/auth/confirm', { secret: '000000' }, cookieOf(s))).statusCode).toBe(401);
    expect((await post('/auth/confirm', { secret: PIN }, cookieOf(s))).json()).toEqual({
      confirmed: true,
    });
    expect((await post('/auth/confirm', { secret: PIN })).statusCode).toBe(401);
  });
});

describe('OTP safety', () => {
  it('answers unknown numbers the same way but sends nothing', async () => {
    const start = await post('/auth/start', { mobile: '6000000001', ...web });
    expect(start.json()).toMatchObject({ next: 'otp' });
    expect(h.otp.sent.has('6000000001')).toBe(false);
    const verify = await post('/auth/otp/verify', {
      challengeId: start.json().challengeId,
      code: '123456',
      ...web,
    });
    expect(verify.statusCode).toBe(400);
  });

  it('makes people wait 30 seconds between codes, and caps codes per hour', async () => {
    const { mobiles } = await seedSchool(h.platform, [['parent']]);
    const mobile = mobiles[0]!;
    expect((await post('/auth/start', { mobile, ...web })).statusCode).toBe(200);
    expect((await post('/auth/start', { mobile, ...web })).statusCode).toBe(429);
    for (let i = 0; i < 4; i++) {
      h.advance(31 * SEC);
      expect((await post('/auth/start', { mobile, ...web })).statusCode).toBe(200);
    }
    h.advance(31 * SEC);
    const capped = await post('/auth/start', { mobile, ...web });
    expect(capped.statusCode).toBe(429);
    expect(capped.json().message).toMatch(/an hour/);
  });

  it('expires codes after 5 minutes and after 5 wrong tries', async () => {
    const { mobiles } = await seedSchool(h.platform, [['parent']]);
    const mobile = mobiles[0]!;
    const s1 = await post('/auth/start', { mobile, ...web });
    h.advance(5 * MIN + SEC);
    const late = await post('/auth/otp/verify', {
      challengeId: s1.json().challengeId,
      code: h.otp.sent.get(mobile),
      ...web,
    });
    expect(late.statusCode).toBe(400);

    const s2 = await post('/auth/start', { mobile, ...web });
    const code = h.otp.sent.get(mobile)!;
    const wrong = code === '999999' ? '888888' : '999999';
    for (let i = 0; i < 5; i++) {
      await post('/auth/otp/verify', { challengeId: s2.json().challengeId, code: wrong, ...web });
    }
    const tooMany = await post('/auth/otp/verify', {
      challengeId: s2.json().challengeId,
      code,
      ...web,
    });
    expect(tooMany.statusCode).toBe(400);
  });

  it('only accepts the code on the device that asked for it', async () => {
    const { mobiles } = await seedSchool(h.platform, [['parent']]);
    const mobile = mobiles[0]!;
    const s = await post('/auth/start', { mobile, ...web });
    const other = await post('/auth/otp/verify', {
      challengeId: s.json().challengeId,
      code: h.otp.sent.get(mobile),
      ...phone,
    });
    expect(other.statusCode).toBe(400);
  });
});

describe('school switcher', () => {
  it('uses the x-school-id header when a person belongs to two schools', async () => {
    const a = await seedSchool(h.platform, [['teacher']]);
    const mobile = a.mobiles[0]!;
    const userId = a.members[0]!.userId;
    const b = await seedSchool(h.platform, [['admin']]);
    await h.platform
      .insert(schoolMembership)
      .values({ schoolId: b.school.id, userId, roles: ['parent'], status: 'active' });

    const s = await firstSignIn(mobile, web);
    const headers = cookieOf(s);
    const me = (await get('/me', headers)).json();
    expect(me.memberships).toHaveLength(2);
    expect(me.currentSchoolId).toBeNull();

    expect((await get('/school', headers)).json().error).toBe('no_school');
    const inA = await get('/school', { ...headers, 'x-school-id': a.school.id });
    expect(inA.json().id).toBe(a.school.id);
    // In school B this person is only a parent, so staff routes are closed.
    expect((await get('/school', { ...headers, 'x-school-id': b.school.id })).statusCode).toBe(403);
    // A school they do not belong to gives nothing.
    const c = await seedSchool(h.platform, [['admin']]);
    expect((await get('/school', { ...headers, 'x-school-id': c.school.id })).json().error).toBe(
      'no_school',
    );
  });
});

describe('school registration (FR-ACC-01)', () => {
  const form = {
    schoolName: 'Little Oaks School',
    board: 'state',
    boardName: 'Telangana State Board',
    city: 'Hyderabad',
    state: 'Telangana',
    adminName: 'Sr. Mary Thomas',
    email: 'office@littleoaks.example',
    acceptTerms: true,
  };

  it('checks the mobile by OTP, then creates the school with the caller as Admin', async () => {
    const mobile = '7000000001';
    const noTerms = await post('/auth/register', { ...form, acceptTerms: false, mobile, ...web });
    expect(noTerms.statusCode).toBe(400);

    const start = await post('/auth/register', { ...form, mobile, ...web });
    expect(start.json()).toMatchObject({ next: 'otp' });
    const verified = await post('/auth/otp/verify', {
      challengeId: start.json().challengeId,
      code: h.otp.sent.get(mobile),
      ...web,
    });
    expect(verified.json().next).toBe('set_credential');
    const done = await post('/auth/credential', {
      credentialToken: verified.json().credentialToken,
      kind: 'pin',
      secret: PIN,
      ...web,
    });
    const headers = cookieOf(done);
    const me = (await get('/me', headers)).json();
    expect(me.user).toMatchObject({ mobile, displayName: 'Sr. Mary Thomas' });
    expect(me.memberships).toEqual([
      expect.objectContaining({ schoolName: 'Little Oaks School', roles: ['admin'] }),
    ]);
    const profile = (await get('/school', headers)).json();
    expect(profile).toMatchObject({ board: 'state', city: 'Hyderabad', phone: mobile });
    // Now an Admin, they can start setup.
    const year = await h.app.inject({
      method: 'POST',
      url: '/v1/academic-years',
      payload: { startYear: 2027 },
      headers,
    });
    expect(year.statusCode).toBe(201);

    // A new school tries Pro for 14 days (FR-BIL-04).
    const plan = (await get('/billing/plan', headers)).json();
    expect(plan.current).toMatchObject({ code: 'pro_300', status: 'trial', isPro: true });
    expect(plan.plans.map((p: { code: string }) => p.code)).toContain('free');
    // With 50 free message credits that end with the trial.
    const credits = (await get('/billing/credits', headers)).json();
    expect(credits.lots).toMatchObject([{ kind: 'grant', credits: 50, note: 'Trial credits' }]);

    // One trial per mobile: a second school from the same number starts on Free.
    h.advance(31 * SEC);
    const again = await post('/auth/register', {
      ...form,
      schoolName: 'Oaks Annexe',
      mobile,
      ...web,
    });
    const second = await post('/auth/otp/verify', {
      challengeId: again.json().challengeId,
      code: h.otp.sent.get(mobile),
      ...web,
    });
    const trials = await h.platform
      .select({ name: school.name })
      .from(schoolSubscription)
      .innerJoin(school, eq(school.id, schoolSubscription.schoolId))
      .where(eq(school.phone, mobile));
    expect(second.json()).toMatchObject({ signedIn: true });
    expect(trials).toEqual([{ name: 'Little Oaks School' }]);
  });

  it('lets an existing user register a second school without a new PIN', async () => {
    const { mobiles } = await seedSchool(h.platform, [['teacher']]);
    const mobile = mobiles[0]!;
    await firstSignIn(mobile, web);
    h.advance(31 * SEC);
    const start = await post('/auth/register', {
      ...form,
      schoolName: 'Second Campus',
      mobile,
      ...web,
    });
    const res = await post('/auth/otp/verify', {
      challengeId: start.json().challengeId,
      code: h.otp.sent.get(mobile),
      ...web,
    });
    expect(res.json()).toMatchObject({ signedIn: true });
    const me = (await get('/me', cookieOf(res))).json();
    expect(me.memberships.map((m: { schoolName: string }) => m.schoolName).sort()).toEqual(
      ['Second Campus', expect.stringContaining('Test School')].sort(),
    );
  });
});

describe('sign-up text limit (SMS pumping guard)', () => {
  it('stops sending sign-up codes to new numbers after 100 in an hour', async () => {
    // Rows dated ahead of any test clock count as "this hour"; moved into the past afterwards.
    const now = new Date(Date.now() + 365 * 24 * 60 * MIN);
    await h.platform.insert(otpChallenge).values(
      Array.from({ length: SIGNUP_OTP_PER_HOUR }, (_, i) => ({
        id: crypto.randomUUID(),
        mobile: `79${String(i).padStart(8, '0')}`,
        userId: null,
        purpose: 'signup' as const,
        deviceId: 'browser-0001',
        codeHash: 'x',
        ip: `10.0.${Math.floor(i / 250)}.${i % 250}`,
        createdAt: now,
        expiresAt: new Date(now.getTime() + 5 * MIN),
      })),
    );
    const res = await post('/auth/register', {
      schoolName: 'Pump School',
      board: 'cbse',
      city: 'Hyderabad',
      state: 'Telangana',
      adminName: 'Someone',
      acceptTerms: true,
      mobile: '7899999999',
      ...web,
    });
    expect(res.json()).toMatchObject({ error: 'busy' });
    expect(res.statusCode).toBe(429);
    expect(h.otp.sent.has('7899999999')).toBe(false);
    await h.platform
      .update(otpChallenge)
      .set({ createdAt: new Date('2000-01-01'), expiresAt: new Date('2000-01-01') })
      .where(eq(otpChallenge.codeHash, 'x'));
  });
});
