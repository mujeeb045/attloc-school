import pg from 'pg';
import { ensureLoginUser } from '../src/login-users.js';
import { runMigrations } from '../src/migrate.js';
import { adminUrl, ownerUrl, testDbName } from './urls.js';

/** Builds a fresh test database, applies every migration and creates the two login users. */
export default async function setup(): Promise<void> {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`drop database if exists ${testDbName} with (force)`);
    await admin.query(`create database ${testDbName}`);
  } finally {
    await admin.end();
  }

  await runMigrations(ownerUrl);
  await ensureLoginUser(ownerUrl, 'attloc_app_test', 'test', 'attloc_app');
  await ensureLoginUser(ownerUrl, 'attloc_platform_test', 'test', 'attloc_platform');
}
