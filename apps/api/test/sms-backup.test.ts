import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PhoneTokenVerifier } from '../src/modules/auth/firebase.js';
import { startHarness, type Harness } from './harness.js';

/** Stands in for Firebase: a token is "firebase-token:<number>". */
const PREFIX = 'firebase-token:';
const tokenFor = (phone: string) => `${PREFIX}${phone}`;
const verifier: PhoneTokenVerifier = {
  verify: async (t) => (t.startsWith(PREFIX) ? t.slice(PREFIX.length) : null),
};
const LIMIT = 3;
const alerts: number[] = [];
let h: Harness;

beforeAll(async () => {
  h = await startHarness({
    realSignIn: true,
    smsBackup: { verifier, dailyLimit: LIMIT, onDailyLimit: (n) => alerts.push(n) },
  });
});
afterAll(async () => {
  await h.close();
});

const web = { platform: 'web', deviceId: 'browser-sms-01' } as const;
// Its own caller address, clear of the per-IP code limits other test files use up.
const post = (url: string, payload: object) =>
  h.app.inject({ method: 'POST', url: `/v1${url}`, payload, remoteAddress: '10.77.0.1' });
const SEC = 1000;

/** A school sign-up waiting for its code (the WhatsApp message "didn't arrive"). */
async function signup(mobile: string) {
  const r = await post('/auth/register', {
    schoolName: 'Backup SMS School',
    board: 'cbse',
    city: 'Hyderabad',
    state: 'Telangana',
    adminName: 'Office Head',
    acceptTerms: true,
    mobile,
    ...web,
  });
  expect(r.statusCode).toBe(200);
  return r.json().challengeId as string;
}

describe('sign-in code by SMS when WhatsApp does not arrive', () => {
  it('waits for WhatsApp first, then lets the Firebase SMS stand in for the code', async () => {
    const mobile = '7811100001';
    const challengeId = await signup(mobile);
    const early = await post('/auth/otp/sms', { challengeId, ...web });
    expect(early.json().error).toBe('too_soon');

    h.advance(25 * SEC);
    // A token without the SMS step having been allowed is refused.
    const skipped = await post('/auth/otp/verify-sms', {
      challengeId,
      idToken: tokenFor(`+91${mobile}`),
      ...web,
    });
    expect(skipped.statusCode).toBe(400);

    const sms = await post('/auth/otp/sms', { challengeId, ...web });
    expect(sms.json()).toEqual({ phoneNumber: `+91${mobile}` });

    const wrongPhone = await post('/auth/otp/verify-sms', {
      challengeId,
      idToken: tokenFor('+917000000000'),
      ...web,
    });
    expect(wrongPhone.json().error).toBe('wrong_code');

    const ok = await post('/auth/otp/verify-sms', {
      challengeId,
      idToken: tokenFor(`+91${mobile}`),
      ...web,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().next).toBe('set_credential');
  });

  it('stops at the daily limit for the whole platform and raises an alert', async () => {
    // One SMS was used above; two more fill the limit of 3.
    for (const m of ['7811100002', '7811100003']) {
      const c = await signup(m);
      h.advance(25 * SEC);
      expect((await post('/auth/otp/sms', { challengeId: c, ...web })).statusCode).toBe(200);
    }
    const c = await signup('7811100004');
    h.advance(25 * SEC);
    const full = await post('/auth/otp/sms', { challengeId: c, ...web });
    expect(full.statusCode).toBe(429);
    expect(full.json().error).toBe('sms_busy');
    expect(alerts).toEqual([LIMIT]);
  });
});
