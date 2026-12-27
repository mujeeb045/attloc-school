import { generateKeyPairSync, createSign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { FirebasePhoneVerifier } from '../src/modules/auth/firebase.js';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
const NOW = 1_800_000_000;
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');

function token(claims: Record<string, unknown>, kid = 'k1') {
  const head = b64({ alg: 'RS256', kid, typ: 'JWT' });
  const body = b64({
    aud: 'attloc-e323b',
    iss: 'https://securetoken.google.com/attloc-e323b',
    sub: 'uid1',
    iat: NOW - 10,
    exp: NOW + 3600,
    auth_time: NOW - 10,
    phone_number: '+919000000001',
    firebase: { sign_in_provider: 'phone' },
    ...claims,
  });
  const sig = createSign('RSA-SHA256').update(`${head}.${body}`).sign(privateKey, 'base64url');
  return `${head}.${body}.${sig}`;
}

const verifier = new FirebasePhoneVerifier(
  'attloc-e323b',
  () => new Date(NOW * 1000),
  async () => ({ keys: [jwk], maxAgeMs: 3_600_000 }),
);

describe('Firebase phone token check', () => {
  it('accepts a fresh phone sign-in for our project', async () => {
    expect(await verifier.verify(token({}))).toBe('+919000000001');
  });

  it.each([
    ['another project', { aud: 'someone-else' }],
    ['expired', { exp: NOW - 1 }],
    ['an old SMS check', { auth_time: NOW - 3600 }],
    ['not a phone sign-in', { firebase: { sign_in_provider: 'password' } }],
    ['no phone number', { phone_number: undefined }],
  ])('refuses %s', async (_label, claims) => {
    expect(await verifier.verify(token(claims))).toBeNull();
  });

  it('refuses a changed token or an unknown key', async () => {
    const t = token({});
    const [h, , s] = t.split('.');
    const forged = `${h}.${b64({ phone_number: '+919999999999' })}.${s}`;
    expect(await verifier.verify(forged)).toBeNull();
    expect(await verifier.verify(token({}, 'other'))).toBeNull();
    expect(await verifier.verify('not-a-token')).toBeNull();
  });
});
