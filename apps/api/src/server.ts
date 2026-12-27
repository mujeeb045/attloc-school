import { createDb, createPool, Msg91SmsSender } from '@attloc/db';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { LocalFileStore, S3FileStore } from './files.js';
import { ConsoleOtpSender, SmsOtpSender } from './modules/auth/otp-sender.js';

const config = loadConfig();
const pool = createPool(config.DATABASE_URL);
const platformPool = createPool(config.PLATFORM_DATABASE_URL, 5);
// Production needs the real SMS sender and S3: never log codes or keep files on the server.
if (config.NODE_ENV === 'production' && (config.OTP_PROVIDER !== 'msg91' || !config.S3_BUCKET)) {
  throw new Error('Production needs OTP_PROVIDER=msg91 (with MSG91_AUTH_KEY) and S3_BUCKET.');
}
const otpSender =
  config.OTP_PROVIDER === 'msg91' && config.MSG91_AUTH_KEY
    ? new SmsOtpSender(
        new Msg91SmsSender({
          authKey: config.MSG91_AUTH_KEY,
          flows: JSON.parse(config.SMS_TEMPLATES) as Record<string, string>,
        }),
      )
    : new ConsoleOtpSender();
const fileStore = config.S3_BUCKET
  ? new S3FileStore(config.S3_BUCKET, config.AWS_REGION)
  : new LocalFileStore(config.FILE_DIR);
const app = buildApp({
  db: createDb(pool),
  platformDb: createDb(platformPool),
  authSecret: config.AUTH_SECRET,
  dataKey: config.DATA_KEY,
  otpSender,
  fileStore,
  secureCookies: config.NODE_ENV !== 'development',
  logLevel: config.LOG_LEVEL,
  trustProxy: config.TRUST_PROXY,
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
