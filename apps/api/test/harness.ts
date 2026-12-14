import type { FastifyInstance } from 'fastify';
import { createDb, createPool, school, schoolMembership, userAccount, type Db } from '@attloc/db';
import { testDatabase } from '@attloc/db/testing';
import type pg from 'pg';
import { buildApp } from '../src/app.js';
import type { Auth, MemberRole } from '../src/auth.js';

export const TEST_DB = 'attloc_api_test';

/**
 * A real API on the test database. Requests name their caller with the x-test-auth header,
 * standing in for sign-in until WBS 1.4.2.
 */
export interface Harness {
  app: FastifyInstance;
  platform: Db;
  close(): Promise<void>;
}

export async function startHarness(): Promise<Harness> {
  const urls = testDatabase(TEST_DB);
  const pools: pg.Pool[] = [createPool(urls.appUrl), createPool(urls.platformUrl)];
  const [db, platform] = pools.map(createDb) as [Db, Db];
  const app = buildApp({
    db,
    platformDb: platform,
    logLevel: 'silent',
    authenticate: async (req) => {
      const raw = req.headers['x-test-auth'];
      return typeof raw === 'string' ? (JSON.parse(raw) as Auth) : null;
    },
  });
  await app.ready();
  return {
    app,
    platform,
    async close() {
      await app.close();
      await Promise.all(pools.map((p) => p.end()));
    },
  };
}

let counter = 0;

/** A school with one member per role asked for. */
export async function seedSchool(platform: Db, roles: MemberRole[][] = [['admin'], ['teacher']]) {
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
  for (const [i, r] of roles.entries()) {
    const [u] = await platform
      .insert(userAccount)
      .values({
        mobile: `9${String(counter).padStart(6, '0')}${String(i).padStart(3, '0')}`,
        displayName: r.join('+'),
      })
      .returning();
    const [m] = await platform
      .insert(schoolMembership)
      .values({ schoolId: s!.id, userId: u!.id, roles: r, status: 'active' })
      .returning();
    members.push({ userId: u!.id, schoolId: s!.id, membershipId: m!.id, roles: r });
  }
  return { school: s!, members };
}

export function as(auth: Auth) {
  return { 'x-test-auth': JSON.stringify(auth) };
}
