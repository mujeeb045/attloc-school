import { runMigrations } from './migrate.js';

const url = process.env.DATABASE_OWNER_URL;
if (!url) {
  process.stderr.write('Set DATABASE_OWNER_URL to the schema owner connection string.\n');
  process.exit(1);
}
await runMigrations(url);
process.stdout.write('Migrations applied.\n');
