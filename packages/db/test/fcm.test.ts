import { generateKeyPairSync, createVerify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { FcmPushSender } from '../src/push.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const account = {
  project_id: 'attloc-test',
  client_email: 'push@attloc-test.iam.gserviceaccount.com',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
};

function fakeFetch(sendStatus: number, sendBody: object) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (url.includes('oauth2')) {
      return new Response(JSON.stringify({ access_token: 'tok-1', expires_in: 3600 }));
    }
    return new Response(JSON.stringify(sendBody), { status: sendStatus });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

describe('Firebase push sender', () => {
  it('signs in with a signed key, sends, and reuses the access token', async () => {
    const f = fakeFetch(200, { name: 'projects/attloc-test/messages/42' });
    const s = new FcmPushSender(account, f.fn);
    const p = { token: 'phone-1', title: 'Hi', body: 'Body', data: { link: '/x' } };
    expect(await s.send(p)).toEqual({ ok: true, id: 'projects/attloc-test/messages/42' });
    await s.send(p);
    expect(f.calls.filter((c) => c.url.includes('oauth2'))).toHaveLength(1);
    const assertion = new URLSearchParams(String(f.calls[0]!.init.body)).get('assertion')!;
    const [h, c, sig] = assertion.split('.');
    const ok = createVerify('RSA-SHA256')
      .update(`${h}.${c}`)
      .verify(publicKey, Buffer.from(sig!, 'base64url'));
    expect(ok).toBe(true);
    expect(JSON.parse(Buffer.from(c!, 'base64url').toString()).iss).toBe(account.client_email);
    const send = f.calls[1]!;
    expect(send.url).toBe('https://fcm.googleapis.com/v1/projects/attloc-test/messages:send');
    expect((send.init.headers as Record<string, string>).authorization).toBe('Bearer tok-1');
    expect(JSON.parse(String(send.init.body)).message.token).toBe('phone-1');
  });

  it('reports a phone Firebase no longer knows as gone', async () => {
    const f = fakeFetch(404, {
      error: {
        status: 'NOT_FOUND',
        message: 'Requested entity was not found.',
        details: [{ errorCode: 'UNREGISTERED' }],
      },
    });
    const r = await new FcmPushSender(account, f.fn).send({
      token: 'old',
      title: 't',
      body: 'b',
      data: {},
    });
    expect(r).toMatchObject({ ok: false, tokenGone: true });
  });
});
