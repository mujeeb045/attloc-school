import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTestDatabase } from '@attloc/db/testing';

/*
 * Starts what the browser tests need: a fresh attloc_e2e_test database and the API on :3000
 * (test payment gateway, sign-in codes written to .api.log for the tests to read). Playwright
 * runs this as its first web server; the web app is the second.
 */

const db = await createTestDatabase('attloc_e2e_test');
const log = createWriteStream(fileURLToPath(new URL('./.api.log', import.meta.url)));
const api = spawn('pnpm', ['exec', 'tsx', '--conditions=development', 'src/server.ts'], {
  cwd: fileURLToPath(new URL('../api', import.meta.url)),
  env: {
    ...process.env,
    NODE_ENV: 'development',
    PORT: '3000',
    LOG_LEVEL: 'warn',
    DATABASE_URL: db.appUrl,
    PLATFORM_DATABASE_URL: db.platformUrl,
    DATABASE_OWNER_URL: db.ownerUrl,
    QUEUE_DATABASE_URL: db.ownerUrl,
    AUTH_SECRET: 'e2e-secret-0123456789abcdef0123456789abcdef',
    DATA_KEY: 'e2e-data-key-0123456789abcdef0123456789abcdef',
    PAYMENT_GATEWAY: '',
    FILE_DIR: fileURLToPath(new URL('./.files', import.meta.url)),
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
api.stdout.pipe(log);
api.stderr.pipe(process.stderr);
api.on('exit', (code) => process.exit(code ?? 1));
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => api.kill(sig));
