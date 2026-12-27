import { createPublicKey, createVerify, type JsonWebKey, type KeyObject } from 'node:crypto';

/**
 * Checks Firebase phone sign-in ID tokens (the SMS backup to WhatsApp codes) without the
 * Firebase Admin SDK: RS256 signed by Google's securetoken keys, for our project only.
 * https://firebase.google.com/docs/auth/admin/verify-id-tokens#verify_id_tokens_using_a_third-party_jwt_library
 */
export interface PhoneTokenVerifier {
  /** The verified phone number (E.164, e.g. +919000000001), or null if the token is no good. */
  verify(idToken: string): Promise<string | null>;
}

export const GOOGLE_KEYS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

type KeySource = () => Promise<{ keys: (JsonWebKey & { kid: string })[]; maxAgeMs: number }>;

const fetchGoogleKeys: KeySource = async () => {
  const res = await fetch(GOOGLE_KEYS_URL);
  if (!res.ok) throw new Error(`Google keys: HTTP ${res.status}`);
  const maxAge = /max-age=(\d+)/.exec(res.headers.get('cache-control') ?? '')?.[1];
  const body = (await res.json()) as { keys: (JsonWebKey & { kid: string })[] };
  return { keys: body.keys, maxAgeMs: Number(maxAge ?? 3600) * 1000 };
};

const part = (s: string) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) as unknown;

export class FirebasePhoneVerifier implements PhoneTokenVerifier {
  private keys = new Map<string, KeyObject>();
  private keysUntil = 0;

  constructor(
    private readonly projectId: string,
    private readonly now: () => Date = () => new Date(),
    private readonly source: KeySource = fetchGoogleKeys,
    /** The SMS must have been checked recently, not a token saved from earlier. */
    private readonly maxAuthAgeSeconds = 600,
  ) {}

  private async key(kid: string): Promise<KeyObject | undefined> {
    if (!this.keys.has(kid) || this.now().getTime() > this.keysUntil) {
      const { keys, maxAgeMs } = await this.source();
      this.keys = new Map(keys.map((k) => [k.kid, createPublicKey({ key: k, format: 'jwk' })]));
      this.keysUntil = this.now().getTime() + maxAgeMs;
    }
    return this.keys.get(kid);
  }

  async verify(idToken: string): Promise<string | null> {
    const [h, p, sig] = idToken.split('.');
    if (!h || !p || !sig) return null;
    let header: { alg?: string; kid?: string };
    let claims: {
      aud?: string;
      iss?: string;
      sub?: string;
      exp?: number;
      iat?: number;
      auth_time?: number;
      phone_number?: string;
      firebase?: { sign_in_provider?: string };
    };
    try {
      header = part(h) as typeof header;
      claims = part(p) as typeof claims;
    } catch {
      return null;
    }
    if (header.alg !== 'RS256' || !header.kid) return null;
    const key = await this.key(header.kid);
    if (!key) return null;
    const ok = createVerify('RSA-SHA256')
      .update(`${h}.${p}`)
      .verify(key, Buffer.from(sig, 'base64url'));
    if (!ok) return null;
    const now = Math.floor(this.now().getTime() / 1000);
    const skew = 60;
    if (
      claims.aud !== this.projectId ||
      claims.iss !== `https://securetoken.google.com/${this.projectId}` ||
      !claims.sub ||
      !claims.exp ||
      claims.exp <= now ||
      !claims.iat ||
      claims.iat > now + skew ||
      !claims.auth_time ||
      claims.auth_time > now + skew ||
      now - claims.auth_time > this.maxAuthAgeSeconds ||
      claims.firebase?.sign_in_provider !== 'phone' ||
      !claims.phone_number
    ) {
      return null;
    }
    return claims.phone_number;
  }
}
