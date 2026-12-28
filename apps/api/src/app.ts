import { dataRoutes } from './modules/data/routes.js';
import { uploadRoutes } from './modules/uploads/routes.js';
import { publicFileRoutes } from './uploads.js';
import { createHash } from 'node:crypto';
import cookie from '@fastify/cookie';
import Fastify, { type FastifyInstance } from 'fastify';
import { gatewayFrom, sql, type Db, type PaymentGateway } from '@attloc/db';
import type { Authenticate } from './auth.js';
import { FieldCipher } from './crypto.js';
import type { FileStore } from './files.js';
import { registerErrorHandler } from './errors.js';
import { sessionAuthenticate } from './modules/auth/authenticate.js';
import type { OtpSender } from './modules/auth/otp-sender.js';
import { authRoutes } from './modules/auth/routes.js';
import { hasIdentityNumber } from './identity.js';
import { AuthService, type SmsBackupOptions } from './modules/auth/service.js';
import { setupModule } from './modules/setup/index.js';
import { staffRoutes } from './modules/staff/routes.js';
import { studentRoutes } from './modules/students/routes.js';
import { enquiryRoutes } from './modules/enquiries/routes.js';
import { feeRoutes } from './modules/fees/routes.js';
import { attendanceRoutes } from './modules/attendance/routes.js';
import { messageRoutes } from './modules/messages/routes.js';
import { billingRoutes } from './modules/billing/routes.js';
import { parentRoutes } from './modules/parent/routes.js';
import { dashboardRoutes } from './modules/dashboard/routes.js';
import { platformRoutes } from './modules/platform/routes.js';
import { platformSchoolRoutes } from './modules/platform/schools.js';
import type { Seller } from './modules/billing/invoices.js';
import { rolloverRoutes } from './modules/rollover/routes.js';

export interface AppDeps {
  /** Row-level-security bound database (attloc_app). */
  db: Db;
  /** Cross-school database (attloc_platform): sign-in and Super Admin. */
  platformDb: Db;
  /** Server secret for OTP hashes, at least 32 characters. */
  authSecret: string;
  /** Key for encrypted fields (Aadhaar, health notes), at least 32 characters. */
  dataKey: string;
  otpSender: OtpSender;
  /** Where uploaded files are kept (encrypted). */
  fileStore: FileStore;
  /** Mark cookies Secure (HTTPS only). On everywhere except local development and tests. */
  secureCookies?: boolean;
  /** Tests may replace sign-in with their own. */
  authenticate?: Authenticate;
  /** Clock for tests. */
  now?: () => Date;
  /** Our business details for invoices to schools. */
  seller?: Seller;
  /** Payment gateway; default from server settings (the test gateway until Razorpay keys). */
  gateway?: PaymentGateway;
  logLevel?: string;
  /**
   * Which proxies may set X-Forwarded-For (the caller's IP feeds the sign-in rate limits).
   * Default: only a proxy on this machine (nginx), so callers cannot fake their IP.
   */
  trustProxy?: string | boolean;
  /** Backup SMS for sign-in codes (Firebase) and its daily limit; off without a verifier. */
  smsBackup?: SmsBackupOptions;
  /**
   * Parents paying fees through the payment gateway (Razorpay). Off at launch: parents pay
   * the school's UPI ID directly (decided 27 Dec 2026). Attloc's own invoices still use it.
   */
  feesByGateway?: boolean;
  /**
   * Aadhaar and APAAR numbers (and Aadhaar card scans). Off until the legal check is done:
   * the Al Fatima pilot letter keeps them out (28 Dec 2026). The stored columns stay, so
   * switching this on later needs no release.
   */
  identityNumbers?: boolean;
}

declare module 'fastify' {
  interface FastifyInstance {
    db: Db;
    platformDb: Db;
    cipher: FieldCipher;
    fileStore: FileStore;
    seller: Seller;
    gateway: PaymentGateway;
    feesByGateway: boolean;
    identityNumbers: boolean;
    smsBackupToday: () => Promise<{ sent: number; limit: number; on: boolean }>;
  }
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({
    logger: {
      level: deps.logLevel ?? 'info',
      // Personal data never goes to logs (security and privacy design).
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          'res.headers["set-cookie"]',
          '*.mobile',
          '*.pin',
          '*.secret',
          '*.code',
          '*.password',
          '*.aadhaar',
        ],
        censor: '[redacted]',
      },
    },
    genReqId: () => crypto.randomUUID(),
    trustProxy: deps.trustProxy ?? 'loopback',
  });

  app.register(cookie);
  app.decorate('db', deps.db);
  app.decorate('platformDb', deps.platformDb);
  app.decorate('cipher', new FieldCipher(deps.dataKey));
  app.decorate('fileStore', deps.fileStore);
  app.decorate(
    'seller',
    deps.seller ?? { name: 'Attloc', address: 'Hyderabad', state: 'Telangana', gstin: null },
  );
  app.decorate(
    'gateway',
    deps.gateway ??
      gatewayFrom(
        process.env,
        createHash('sha256').update(`fake-gateway:${deps.authSecret}`).digest('hex'),
      ),
  );
  app.decorateRequest('auth', null);
  app.decorateRequest('session', null);
  registerErrorHandler(app);
  app.addHook('onSend', async (req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', 'no-referrer');
    // Answers hold personal data: browsers and proxies must not keep them unless a route says so.
    if (!reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
  });

  const authService = new AuthService(
    deps.platformDb,
    deps.otpSender,
    deps.authSecret,
    deps.now,
    deps.smsBackup ?? {},
  );
  app.decorate('feesByGateway', deps.feesByGateway ?? false);
  app.decorate('identityNumbers', deps.identityNumbers ?? false);
  if (!(deps.identityNumbers ?? false)) {
    // One gate for every form, import and future route: no Aadhaar or APAAR number goes in.
    app.addHook('preHandler', async (req, reply) => {
      if (req.method === 'GET' || !hasIdentityNumber(req.body)) return;
      return reply.code(400).send({
        error: 'identity_off',
        message: 'Aadhaar and APAAR numbers are switched off for now. Leave them blank.',
      });
    });
  }
  app.decorate('smsBackupToday', () => authService.smsBackupToday());
  const authenticate = deps.authenticate ?? sessionAuthenticate(authService);
  app.addHook('onRequest', async (req) => {
    req.auth = await authenticate(req);
  });

  /** Liveness: the process is up. */
  app.get('/health', async () => ({ status: 'ok' }));

  /** Readiness: the database answers. */
  app.get('/ready', async (_req, reply) => {
    try {
      await deps.db.execute(sql`select 1`);
      return { status: 'ok' };
    } catch (err) {
      app.log.error({ err }, 'database not reachable');
      return reply.code(503).send({ status: 'unavailable' });
    }
  });

  app.register(authRoutes(authService, { secureCookies: deps.secureCookies ?? true }), {
    prefix: '/v1',
  });
  app.register(setupModule, { prefix: '/v1' });
  app.register(staffRoutes, { prefix: '/v1' });
  app.register(studentRoutes, { prefix: '/v1' });
  app.register(enquiryRoutes, { prefix: '/v1' });
  app.register(feeRoutes, { prefix: '/v1' });
  app.register(attendanceRoutes, { prefix: '/v1' });
  app.register(messageRoutes, { prefix: '/v1' });
  app.register(billingRoutes, { prefix: '/v1' });
  app.register(parentRoutes, { prefix: '/v1' });
  app.register(dashboardRoutes, { prefix: '/v1' });
  app.register(platformRoutes(authService), { prefix: '/v1' });
  app.register(platformSchoolRoutes, { prefix: '/v1' });
  app.register(rolloverRoutes, { prefix: '/v1' });
  app.register(dataRoutes, { prefix: '/v1' });
  app.register(uploadRoutes, { prefix: '/v1' });
  app.register(publicFileRoutes, { prefix: '/v1' });

  return app;
}
