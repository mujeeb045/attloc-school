import { ensureLoginUser } from './login-users.js';

/** Creates the local login users named in .env.example. Never run against production. */
const url = process.env.DATABASE_OWNER_URL;
if (!url) {
  process.stderr.write('Set DATABASE_OWNER_URL to the schema owner connection string.\n');
  process.exit(1);
}
await ensureLoginUser(url, 'attloc_api', 'attloc_api', 'attloc_app');
await ensureLoginUser(url, 'attloc_admin', 'attloc_admin', 'attloc_platform');
process.stdout.write('Local login users ready: attloc_api, attloc_admin.\n');
