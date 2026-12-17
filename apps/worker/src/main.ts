import { PgBoss } from 'pg-boss';
import { createDb, createPool, LocalFileStore, pushSenderFrom, S3FileStore } from '@attloc/db';
import { z } from 'zod';
import { registerQueues } from './queues.js';

const env = z
  .object({
    /** Owner-level connection: pg-boss keeps its own tables in the pgboss schema. */
    QUEUE_DATABASE_URL: z.string().url(),
    /** Cross-school runtime role (attloc_platform) for scheduled school jobs. */
    PLATFORM_DATABASE_URL: z.string().url(),
    /** Our business details on renewal invoices (same as the API's; FR-BIL-03). */
    SELLER_NAME: z.string().default('Attloc'),
    SELLER_ADDRESS: z.string().default(''),
    SELLER_STATE: z.string().default('Telangana'),
    /** Empty until Attloc is GST-registered: invoices then carry no GST. */
    SELLER_GSTIN: z.string().trim().default(''),
    /** Same file storage as the API, so erased schools' files can be removed (FR-DAT-02). */
    S3_BUCKET: z.string().default(''),
    AWS_REGION: z.string().default('ap-south-1'),
    FILE_DIR: z.string().default('../api/.files'),
    /** Path to the Firebase service account key (.json) on the server; empty = log pushes. */
    FIREBASE_SERVICE_ACCOUNT_FILE: z.string().default(''),
  })
  .parse(process.env);

const log = (msg: string) => process.stdout.write(`${new Date().toISOString()} worker ${msg}\n`);

const boss = new PgBoss({ connectionString: env.QUEUE_DATABASE_URL, schema: 'pgboss' });
boss.on('error', (err) => log(`error ${err instanceof Error ? err.message : String(err)}`));

await boss.start();
const pool = createPool(env.PLATFORM_DATABASE_URL, 3);
await registerQueues(
  boss,
  createDb(pool),
  log,
  {
    name: env.SELLER_NAME,
    address: env.SELLER_ADDRESS,
    state: env.SELLER_STATE,
    gstin: env.SELLER_GSTIN || null,
  },
  env.S3_BUCKET ? new S3FileStore(env.S3_BUCKET, env.AWS_REGION) : new LocalFileStore(env.FILE_DIR),
  await pushSenderFrom(env, log),
);
log('started');

async function shutdown(): Promise<void> {
  await boss.stop({ graceful: true });
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
