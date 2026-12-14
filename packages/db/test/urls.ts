import { testDatabase } from '../src/testing.js';

export const testDbName = process.env.TEST_DATABASE_NAME ?? 'attloc_db_test';
export const { ownerUrl, appUrl, platformUrl } = testDatabase(testDbName);
