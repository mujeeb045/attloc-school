import { PgBoss } from 'pg-boss';
import { z } from 'zod';
import { registerQueues } from './queues.js';

const env = z
  .object({
    /** Owner-level connection: pg-boss keeps its own tables in the pgboss schema. */
    QUEUE_DATABASE_URL: z.string().url(),
  })
  .parse(process.env);

const log = (msg: string) => process.stdout.write(`${new Date().toISOString()} worker ${msg}\n`);

const boss = new PgBoss({ connectionString: env.QUEUE_DATABASE_URL, schema: 'pgboss' });
boss.on('error', (err) => log(`error ${err instanceof Error ? err.message : String(err)}`));

await boss.start();
await registerQueues(boss, log);
log('started');

async function shutdown(): Promise<void> {
  await boss.stop({ graceful: true });
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
