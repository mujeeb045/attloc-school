import { createDb, createPool } from '@attloc/db';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { ConsoleOtpSender } from './modules/auth/otp-sender.js';

const config = loadConfig();
const pool = createPool(config.DATABASE_URL);
const platformPool = createPool(config.PLATFORM_DATABASE_URL, 5);
if (config.NODE_ENV === 'production') {
  // The SMS gateway adapter arrives with WBS 1.5.4; never log real codes.
  throw new Error('No SMS sender configured for production yet (WBS 1.5.4).');
}
const app = buildApp({
  db: createDb(pool),
  platformDb: createDb(platformPool),
  authSecret: config.AUTH_SECRET,
  dataKey: config.DATA_KEY,
  otpSender: new ConsoleOtpSender(),
  secureCookies: config.NODE_ENV !== 'development',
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
