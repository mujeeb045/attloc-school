import type { SmsBackupOptions } from '../src/modules/auth/service.js';
import type { FastifyInstance } from 'fastify';
import { createDb, createPool, school, schoolMembership, userAccount, type Db } from '@attloc/db';
import { testDatabase } from '@attloc/db/testing';
import type pg from 'pg';
import { buildApp } from '../src/app.js';
import type { Auth, MemberRole } from '../src/auth.js';
import { MemoryFileStore } from '../src/files.js';
import { MemoryOtpSender } from '../src/modules/auth/otp-sender.js';

export const TEST_DB = 'attloc_api_test';

/**
 * A real API on the test database. Requests name their caller with the x-test-auth header,
 * standing in for sign-in until WBS 1.4.2.
 */
export interface Harness {
  app: FastifyInstance;
  platform: Db;
  otp: MemoryOtpSender;
  /** Move the API's clock forward, for expiry and lockout tests. */
  advance(ms: number): void;
  close(): Promise<void>;
}

export async function startHarness(
  opts: { realSignIn?: boolean; smsBackup?: SmsBackupOptions; identityNumbers?: boolean } = {},
): Promise<Harness> {
  const otp = new MemoryOtpSender();
  const files = new MemoryFileStore();
  let offset = 0;
  const urls = testDatabase(TEST_DB);
  const pools: pg.Pool[] = [createPool(urls.appUrl), createPool(urls.platformUrl)];
  const [db, platform] = pools.map(createDb) as [Db, Db];
  const app = buildApp({
    db,
    platformDb: platform,
    logLevel: process.env.TEST_LOG ?? 'silent',
    authSecret: 'test-secret-'.padEnd(40, 'x'),
    dataKey: 'test-data-key-'.padEnd(40, 'y'),
    otpSender: otp,
    fileStore: files,
    secureCookies: false,
    now: () => new Date(Date.now() + offset),
    ...(opts.smsBackup ? { smsBackup: opts.smsBackup } : {}),
    // The gateway tests still cover Razorpay fee payment, switched off in production.
    feesByGateway: true,
    identityNumbers: opts.identityNumbers ?? true,
    ...(opts.realSignIn
      ? {}
      : {
          authenticate: async (req) => {
            const raw = req.headers['x-test-auth'];
            if (typeof raw !== 'string') return null;
            // { userId } alone is a signed-in person with no school (a Super Admin).
            const auth = JSON.parse(raw) as Partial<Auth> & { userId: string };
            req.session = { sessionId: `test-${auth.userId}`, userId: auth.userId };
            return auth.schoolId ? (auth as Auth) : null;
          },
        }),
  });
  await app.ready();
  return {
    app,
    platform,
    otp,
    advance(ms) {
      offset += ms;
    },
    async close() {
      await app.close();
      await Promise.all(pools.map((p) => p.end()));
    },
  };
}

let counter = 0;
/** Differs per test file, so files never hand out the same mobile number. */
const filePrefix = String(10000 + Math.floor(Math.random() * 89999));

/** A school with one member per role asked for. */
export async function seedSchool(
  platform: Db,
  roles: MemberRole[][] = [['admin'], ['teacher']],
  opts: { status?: 'invited' | 'active' } = {},
) {
  counter += 1;
  const tag = `${Date.now()}${counter}`;
  const [s] = await platform
    .insert(school)
    .values({
      name: `Test School ${tag}`,
      slug: `test-${tag}`,
      board: 'state',
      boardName: 'Telangana',
    })
    .returning();
  const members: Auth[] = [];
  const mobiles: string[] = [];
  for (const [i, r] of roles.entries()) {
    const [u] = await platform
      .insert(userAccount)
      .values({
        mobile: `9${filePrefix}${String(counter).padStart(2, '0')}${String(i).padStart(2, '0')}`,
        displayName: r.join('+'),
      })
      .returning();
    const [m] = await platform
      .insert(schoolMembership)
      .values({ schoolId: s!.id, userId: u!.id, roles: r, status: opts.status ?? 'active' })
      .returning();
    mobiles.push(u!.mobile);
    members.push({ userId: u!.id, schoolId: s!.id, membershipId: m!.id, roles: r });
  }
  return { school: s!, members, mobiles };
}

export function as(auth: Auth) {
  return { 'x-test-auth': JSON.stringify(auth) };
}
