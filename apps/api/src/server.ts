import { createDb, createPool } from '@attloc/db';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
const pool = createPool(config.DATABASE_URL);
const platformPool = createPool(config.PLATFORM_DATABASE_URL, 5);
const app = buildApp({
  db: createDb(pool),
  platformDb: createDb(platformPool),
  logLevel: config.LOG_LEVEL,
});

async function shutdown(signal: string): Promise<void> {
  app.log.info({ signal }, 'shutting down');
  await app.close();
  await Promise.all([pool.end(), platformPool.end()]);
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ host: config.HOST, port: config.PORT });
