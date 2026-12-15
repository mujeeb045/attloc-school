import { createDb, createPool } from '@attloc/db';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { LocalFileStore } from './files.js';
import { ConsoleOtpSender } from './modules/auth/otp-sender.js';

const config = loadConfig();
const pool = createPool(config.DATABASE_URL);
const platformPool = createPool(config.PLATFORM_DATABASE_URL, 5);
if (config.NODE_ENV === 'production') {
  // The SMS gateway (WBS 1.5.4) and S3 file store (WBS 1.5.1) adapters come with hosting.
  throw new Error('No SMS sender or S3 file store configured for production yet (WBS 1.5).');
}
const app = buildApp({
  db: createDb(pool),
  platformDb: createDb(platformPool),
  authSecret: config.AUTH_SECRET,
  dataKey: config.DATA_KEY,
  otpSender: new ConsoleOtpSender(),
  fileStore: new LocalFileStore(config.FILE_DIR),
  secureCookies: config.NODE_ENV !== 'development',
  logLevel: config.LOG_LEVEL,
  seller: {
    name: config.SELLER_NAME,
    address: config.SELLER_ADDRESS,
    state: config.SELLER_STATE,
    gstin: config.SELLER_GSTIN || null,
  },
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
