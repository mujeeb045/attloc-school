import { describe, expect, it } from 'vitest';
import type { Db } from '@attloc/db';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { MemoryFileStore } from '../src/files.js';
import { MemoryOtpSender } from '../src/modules/auth/otp-sender.js';

const secrets = {
  authSecret: 'x'.repeat(32),
  dataKey: 'k'.repeat(32),
  fileStore: new MemoryFileStore(),
  otpSender: new MemoryOtpSender(),
};

function fakeDb(ok: boolean): Db {
  return {
    execute: async () => {
      if (!ok) throw new Error('connection refused');
      return { rows: [] };
    },
  } as unknown as Db;
}

describe('health endpoints', () => {
  it('reports liveness', async () => {
    const app = buildApp({
      db: fakeDb(true),
      platformDb: fakeDb(true),
      logLevel: 'silent',
      ...secrets,
    });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('reports not ready when the database is down', async () => {
    const app = buildApp({
      db: fakeDb(false),
      platformDb: fakeDb(false),
      logLevel: 'silent',
      ...secrets,
    });
    const res = await app.inject({ method: 'GET', url: '/ready' });
    expect(res.statusCode).toBe(503);
  });
});

describe('loadConfig', () => {
  it('needs both database urls', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });

  it('applies defaults', () => {
    const config = loadConfig({
      DATABASE_URL: 'postgres://a:b@localhost/x',
      PLATFORM_DATABASE_URL: 'postgres://c:d@localhost/x',
      AUTH_SECRET: 'y'.repeat(32),
      DATA_KEY: 'z'.repeat(32),
    });
    expect(config.PORT).toBe(3000);
    expect(config.NODE_ENV).toBe('development');
  });
});

describe('security headers', () => {
  const build = (trustProxy?: string | boolean) =>
    buildApp({
      db: fakeDb(true),
      platformDb: fakeDb(true),
      logLevel: 'silent',
      ...secrets,
      ...(trustProxy === undefined ? {} : { trustProxy }),
    });

  it('stops sniffing, framing, referrers and caching on every answer', async () => {
    const res = await build().inject({ method: 'GET', url: '/health' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('only believes X-Forwarded-For from a proxy on this machine', async () => {
    const app = build();
    app.get('/ip', async (req) => ({ ip: req.ip }));
    const fromLocal = await app.inject({
      method: 'GET',
      url: '/ip',
      remoteAddress: '127.0.0.1',
      headers: { 'x-forwarded-for': '203.0.113.9' },
    });
    expect(fromLocal.json().ip).toBe('203.0.113.9');
    const fromOutside = await app.inject({
      method: 'GET',
      url: '/ip',
      remoteAddress: '198.51.100.7',
      headers: { 'x-forwarded-for': '203.0.113.9' },
    });
    expect(fromOutside.json().ip).toBe('198.51.100.7');
  });
});
