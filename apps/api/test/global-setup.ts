import { createTestDatabase } from '@attloc/db/testing';
import { TEST_DB } from './harness.js';

export default async function setup(): Promise<void> {
  await createTestDatabase(TEST_DB);
}
