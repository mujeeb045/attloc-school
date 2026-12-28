import { z } from 'zod';

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().default('0.0.0.0'),
    PORT: z.coerce.number().int().positive().default(3000),
    /** Proxies allowed to set X-Forwarded-For: "loopback" when nginx runs on the same server. */
    TRUST_PROXY: z.string().default('loopback'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    /** Login user that is a member of attloc_app (row-level security applies). */
    DATABASE_URL: z.string().url(),
    /** Login user that is a member of attloc_platform (Super Admin and sign-in lookups). */
    PLATFORM_DATABASE_URL: z.string().url(),
    /** Server secret for OTP hashes. Generate with: openssl rand -base64 48 */
    AUTH_SECRET: z.string().min(32, 'AUTH_SECRET must be at least 32 characters'),
    /** Separate key for encrypted fields (Aadhaar, health notes). Never reuse AUTH_SECRET. */
    /** Folder for uploaded files in development (production uses S3, WBS 1.5.1). */
    FILE_DIR: z.string().default('./.files'),
    /** S3 bucket for files; when set, files go there instead of FILE_DIR. */
    S3_BUCKET: z.string().default(''),
    AWS_REGION: z.string().default('ap-south-1'),
    /**
     * How sign-in codes go out. "whatsapp" (production since 27 Dec 2026) uses the
     * authentication template WHATSAPP_OTP_TEMPLATE. "msg91" (SMS, MSG91_AUTH_KEY and an OTP
     * flow in SMS_TEMPLATES) needs Attloc's own DLT registration, put off for now.
     * "console" logs codes (development only).
     */
    OTP_PROVIDER: z.enum(['console', 'whatsapp', 'msg91']).default('console'),
    WHATSAPP_PHONE_NUMBER_ID: z.string().default(''),
    WHATSAPP_TOKEN: z.string().default(''),
    WHATSAPP_OTP_TEMPLATE: z.string().default('attloc_otp'),
    /**
     * Backup SMS for sign-in codes through Firebase phone sign-in (project attloc-e323b).
     * Empty = off. Google charges for every SMS, so SMS_BACKUP_DAILY_LIMIT caps the whole
     * platform per day (change it here and restart; no new release needed).
     */
    /** "on" lets parents pay fees through Razorpay. Off at launch (direct UPI instead). */
    FEES_BY_GATEWAY: z.enum(['on', 'off']).default('off'),
    IDENTITY_NUMBERS: z.enum(['on', 'off']).default('off'),
    FIREBASE_PROJECT_ID: z.string().default(''),
    SMS_BACKUP_DAILY_LIMIT: z.coerce.number().int().min(0).default(30),
    /** Where alerts go (the SMS backup's daily limit is reached). Needs EMAIL_FROM in SES. */
    ALERT_EMAIL: z.string().default(''),
    EMAIL_FROM: z.string().default(''),
    MSG91_AUTH_KEY: z.string().default(''),
    SMS_TEMPLATES: z.string().default('{}'),
    DATA_KEY: z.string().min(32, 'DATA_KEY must be at least 32 characters'),
    /** Our business details printed on invoices to schools (FR-BIL-03). */
    SELLER_NAME: z.string().default('Attloc'),
    SELLER_ADDRESS: z.string().default(''),
    SELLER_STATE: z.string().default('Telangana'),
    /**
     * Empty while Attloc is not registered under GST (turnover under ₹20 lakh): invoices then
     * carry no GST. Once set, GST is added to invoices issued from then on.
     */
    SELLER_GSTIN: z
      .string()
      .trim()
      .regex(/^$|^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'SELLER_GSTIN is not a valid GSTIN')
      .default(''),
  })
  .refine((env) => env.DATA_KEY !== env.AUTH_SECRET, {
    message: 'DATA_KEY must differ from AUTH_SECRET',
    path: ['DATA_KEY'],
  });

export type Config = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid environment:\n  ${problems.join('\n  ')}`);
  }
  return parsed.data;
}
