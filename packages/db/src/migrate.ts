import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDb, createPool } from './client.js';

export const migrationsFolder = fileURLToPath(new URL('../migrations', import.meta.url));

/** Apply migrations as the schema owner (never as attloc_app or attloc_platform). */
export async function runMigrations(ownerConnectionString: string): Promise<void> {
  const pool = createPool(ownerConnectionString, 1);
  try {
    await migrate(createDb(pool), { migrationsFolder });
  } finally {
    await pool.end();
  }
}
