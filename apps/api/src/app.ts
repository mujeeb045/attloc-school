import Fastify, { type FastifyInstance } from 'fastify';
import { sql, type Db } from '@attloc/db';
import { notSignedIn, type Authenticate } from './auth.js';
import { registerErrorHandler } from './errors.js';
import { setupModule } from './modules/setup/index.js';

export interface AppDeps {
  /** Row-level-security bound database (attloc_app). */
  db: Db;
  /** Cross-school database (attloc_platform). */
  platformDb: Db;
  /** Who is calling. Sign-in (WBS 1.4.2) supplies the real one. */
  authenticate?: Authenticate;
  logLevel?: string;
}

declare module 'fastify' {
  interface FastifyInstance {
    db: Db;
    platformDb: Db;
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
          '*.mobile',
          '*.pin',
          '*.password',
          '*.aadhaar',
        ],
        censor: '[redacted]',
      },
    },
    genReqId: () => crypto.randomUUID(),
  });

  app.decorate('db', deps.db);
  app.decorate('platformDb', deps.platformDb);
  app.decorateRequest('auth', null);
  registerErrorHandler(app);

  const authenticate = deps.authenticate ?? notSignedIn;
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

  app.register(setupModule, { prefix: '/v1' });

  return app;
}
