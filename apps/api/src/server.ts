import {
  createDb,
  createPool,
  MetaWhatsAppSender,
  Msg91SmsSender,
  SesEmailSender,
} from '@attloc/db';
import { FirebasePhoneVerifier } from './modules/auth/firebase.js';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { LocalFileStore, S3FileStore } from './files.js';
import { ConsoleOtpSender, SmsOtpSender, WhatsAppOtpSender } from './modules/auth/otp-sender.js';

const config = loadConfig();
const pool = createPool(config.DATABASE_URL);
const platformPool = createPool(config.PLATFORM_DATABASE_URL, 5);
// Production needs a real code sender and S3: never log codes or keep files on the server.
const sends = {
  whatsapp: Boolean(config.WHATSAPP_PHONE_NUMBER_ID && config.WHATSAPP_TOKEN),
  msg91: Boolean(config.MSG91_AUTH_KEY),
  console: false,
};
if (config.NODE_ENV === 'production' && (!sends[config.OTP_PROVIDER] || !config.S3_BUCKET)) {
  throw new Error(
    'Production needs OTP_PROVIDER=whatsapp (with WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_TOKEN), ' +
      'or msg91 once DLT is registered, and S3_BUCKET.',
  );
}
const otpSender =
  config.OTP_PROVIDER === 'whatsapp' && sends.whatsapp
    ? new WhatsAppOtpSender(
        new MetaWhatsAppSender({
          phoneNumberId: config.WHATSAPP_PHONE_NUMBER_ID,
          token: config.WHATSAPP_TOKEN,
        }),
        config.WHATSAPP_OTP_TEMPLATE,
      )
    : config.OTP_PROVIDER === 'msg91' && sends.msg91
      ? new SmsOtpSender(
          new Msg91SmsSender({
            authKey: config.MSG91_AUTH_KEY,
            flows: JSON.parse(config.SMS_TEMPLATES) as Record<string, string>,
          }),
        )
      : new ConsoleOtpSender();
// Tell Attloc once a day when the SMS backup's daily limit turns someone away.
let alertedDay = '';
const alertEmail =
  config.ALERT_EMAIL && config.EMAIL_FROM
    ? new SesEmailSender(config.EMAIL_FROM, config.AWS_REGION)
    : null;
function onDailyLimit(limit: number) {
  const day = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  if (day === alertedDay) return;
  alertedDay = day;
  const text =
    `All ${limit} backup SMS for sign-in codes are used up for ${day}. People who don't get ` +
    'the WhatsApp code cannot sign in until tomorrow. To allow more, raise ' +
    'SMS_BACKUP_DAILY_LIMIT in /etc/attloc/api.env and restart the API.';
  app.log.error({ alert: 'sms_backup_daily_limit', limit }, text);
  void alertEmail
    ?.send({ to: config.ALERT_EMAIL, subject: 'Attloc: SMS backup limit reached', text })
    .catch((err: unknown) => app.log.error({ err }, 'alert email failed'));
}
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
  feesByGateway: config.FEES_BY_GATEWAY === 'on',
  identityNumbers: config.IDENTITY_NUMBERS === 'on',
  smsBackup: {
    verifier: config.FIREBASE_PROJECT_ID
      ? new FirebasePhoneVerifier(config.FIREBASE_PROJECT_ID)
      : undefined,
    dailyLimit: config.SMS_BACKUP_DAILY_LIMIT,
    onDailyLimit,
  },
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
