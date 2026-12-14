import { createTestDatabase } from '../src/testing.js';
import { testDbName } from './urls.js';

export default async function setup(): Promise<void> {
  await createTestDatabase(testDbName);
}
