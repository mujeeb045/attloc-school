import pg from 'pg';
import { ensureLoginUser } from './login-users.js';
import { runMigrations } from './migrate.js';

/*
 * Test database helpers, shared by every package whose tests need Postgres.
 * Each package uses its own database name so test runs can't clash.
 */

/** Superuser connection used only to build test databases (CI and local Postgres). */
export const testAdminUrl =
  process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';

export function testUrlFor(database: string, user?: { name: string; password: string }): string {
  const url = new URL(testAdminUrl);
  url.pathname = `/${database}`;
  if (user) {
    url.username = user.name;
    url.password = user.password;
  }
  return url.toString();
}

export interface TestDatabase {
  ownerUrl: string;
  appUrl: string;
  platformUrl: string;
}

export function testDatabase(name: string): TestDatabase {
  return {
    ownerUrl: testUrlFor(name),
    appUrl: testUrlFor(name, { name: 'attloc_app_test', password: 'test' }),
    platformUrl: testUrlFor(name, { name: 'attloc_platform_test', password: 'test' }),
  };
}

/** Drop and rebuild a test database, apply every migration and create the login users. */
export async function createTestDatabase(name: string): Promise<TestDatabase> {
  if (!/^attloc_[a-z0-9_]*test$/.test(name)) {
    throw new Error(`Refusing to rebuild "${name}": test database names end in _test`);
  }
  const admin = new pg.Client({ connectionString: testAdminUrl });
  await admin.connect();
  try {
    await admin.query(`drop database if exists ${name} with (force)`);
    await admin.query(`create database ${name}`);
  } finally {
    await admin.end();
  }
  const db = testDatabase(name);
  await runMigrations(db.ownerUrl);
  await ensureLoginUser(db.ownerUrl, 'attloc_app_test', 'test', 'attloc_app');
  await ensureLoginUser(db.ownerUrl, 'attloc_platform_test', 'test', 'attloc_platform');
  return db;
}
