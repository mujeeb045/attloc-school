import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { mobileSchema } from '@attloc/shared';
import { AppError } from '../../errors.js';
import type { AuthService, Caller, Device, SessionResult } from './service.js';

export const SESSION_COOKIE = 'attloc_session';

const device = z.object({
  deviceId: z.string().trim().min(8).max(100),
  platform: z.enum(['web', 'android']),
  deviceName: z.string().trim().max(100).optional(),
  appVersion: z.string().trim().max(30).optional(),
});

const startBody = z.object({ mobile: mobileSchema, ...device.shape });
const verifyBody = z.object({
  challengeId: z.uuid(),
  code: z.string().regex(/^\d{6}$/, 'The code has 6 digits'),
  ...device.shape,
});
const smsStartBody = z.object({ challengeId: z.uuid(), ...device.shape });
const smsVerifyBody = z.object({
  challengeId: z.uuid(),
  idToken: z.string().min(20).max(4096),
  ...device.shape,
});
const registerBody = z
  .object({
    schoolName: z.string().trim().min(3).max(150),
    board: z.enum(['cbse', 'icse', 'state', 'ib', 'cambridge', 'nios', 'other']),
    boardName: z.string().trim().max(150).optional(),
    city: z.string().trim().min(2).max(100),
    state: z.string().trim().min(2).max(100),
    adminName: z.string().trim().min(2).max(100),
    mobile: mobileSchema,
    email: z.email().optional(),
    acceptTerms: z.literal(true, { error: 'Please accept the Terms to continue' }),
    ...device.shape,
  })
  .refine((v) => !['state', 'other'].includes(v.board) || Boolean(v.boardName), {
    message: 'Name the board',
    path: ['boardName'],
  });
const credentialKind = z.enum(['pin', 'password']);
const setBody = z.object({
  credentialToken: z.string().min(20).max(100),
  kind: credentialKind,
  secret: z.string().max(64),
  ...device.shape,
});
const signInBody = z.object({ mobile: mobileSchema, secret: z.string().max(64), ...device.shape });
const changeBody = z.object({
  current: z.string().max(64),
  kind: credentialKind,
  secret: z.string().max(64),
});

export function caller(req: FastifyRequest): Caller {
  return { ip: req.ip, userAgent: req.headers['user-agent'] };
}

function deviceOf(body: z.infer<typeof device>): Device {
  return body;
}

declare module 'fastify' {
  interface FastifyRequest {
    session: { sessionId: string; userId: string } | null;
  }
}

function requireSession(req: FastifyRequest) {
  if (!req.session) throw new AppError(401, 'not_signed_in', 'Please sign in.');
  return req.session;
}

export function authRoutes(service: AuthService, opts: { secureCookies: boolean }) {
  /**
   * The web app gets the session as an httpOnly cookie that page scripts cannot read;
   * the Android app gets it in the body and keeps it in the phone's secure storage.
   */
  function sendSession(reply: FastifyReply, platform: Device['platform'], s: SessionResult) {
    if (platform === 'web') {
      reply.setCookie(SESSION_COOKIE, s.token, {
        httpOnly: true,
        secure: opts.secureCookies,
        sameSite: 'strict',
        path: '/',
        expires: s.expiresAt,
      });
      return { signedIn: true, expiresAt: s.expiresAt };
    }
    return { signedIn: true, token: s.token, expiresAt: s.expiresAt };
  }

  return async function routes(app: FastifyInstance): Promise<void> {
    app.post('/auth/start', async (req) => {
      const body = startBody.parse(req.body);
      return service.start(body.mobile, deviceOf(body), caller(req));
    });

    app.post('/auth/forgot', async (req) => {
      const body = startBody.parse(req.body);
      return service.forgot(body.mobile, deviceOf(body), caller(req));
    });

    app.post('/auth/register', async (req) => {
      const {
        acceptTerms: _accepted,
        deviceId,
        platform,
        deviceName,
        appVersion,
        ...form
      } = registerBody.parse(req.body);
      return service.register(form, { deviceId, platform, deviceName, appVersion }, caller(req));
    });

    app.post('/auth/otp/verify', async (req, reply) => {
      const body = verifyBody.parse(req.body);
      const result = await service.verifyOtp(
        body.challengeId,
        body.code,
        deviceOf(body),
        caller(req),
      );
      if ('credentialToken' in result) {
        return { next: 'set_credential', credentialToken: result.credentialToken };
      }
      return sendSession(reply, body.platform, result.session);
    });

    /** WhatsApp code not arriving: allow one backup SMS (sent by Firebase from the app). */
    app.post('/auth/otp/sms', async (req) => {
      const body = smsStartBody.parse(req.body);
      return service.smsBackupStart(body.challengeId, deviceOf(body), caller(req));
    });

    /** The backup SMS was checked by Firebase: its ID token stands in for the code. */
    app.post('/auth/otp/verify-sms', async (req, reply) => {
      const body = smsVerifyBody.parse(req.body);
      const result = await service.verifyBySms(
        body.challengeId,
        body.idToken,
        deviceOf(body),
        caller(req),
      );
      if ('credentialToken' in result) {
        return { next: 'set_credential', credentialToken: result.credentialToken };
      }
      return sendSession(reply, body.platform, result.session);
    });

    app.post('/auth/credential', async (req, reply) => {
      const body = setBody.parse(req.body);
      const s = await service.setCredential(
        body.credentialToken,
        body.kind,
        body.secret,
        deviceOf(body),
        caller(req),
      );
      return sendSession(reply, body.platform, s);
    });

    app.post('/auth/sign-in', async (req, reply) => {
      const body = signInBody.parse(req.body);
      const s = await service.signIn(body.mobile, body.secret, deviceOf(body), caller(req));
      return sendSession(reply, body.platform, s);
    });

    app.post('/auth/sign-out', async (req, reply) => {
      const s = requireSession(req);
      await service.signOut(s.sessionId);
      reply.clearCookie(SESSION_COOKIE, { path: '/' });
      return { signedOut: true };
    });

    app.post('/auth/sign-out-others', async (req) => {
      const s = requireSession(req);
      return { signedOut: await service.signOutOthers(s.userId, s.sessionId) };
    });

    /** Re-confirm it is you (PIN or password) before a sensitive step such as paying. */
    app.post('/auth/confirm', async (req) => {
      const s = requireSession(req);
      const body = z.object({ secret: z.string().min(1).max(200) }).parse(req.body);
      await service.confirmCredential(s.userId, body.secret, caller(req));
      return { confirmed: true };
    });

    /** The Android app sends its push token after sign-in and whenever it changes. */
    app.put('/auth/push-token', async (req) => {
      const s = requireSession(req);
      const body = z.object({ token: z.string().min(10).max(4096).nullable() }).parse(req.body);
      await service.setPushToken(s.sessionId, body.token);
      return { saved: true };
    });

    app.post('/auth/change-credential', async (req) => {
      const s = requireSession(req);
      const body = changeBody.parse(req.body);
      await service.changeCredential(
        s.userId,
        s.sessionId,
        body.current,
        body.kind,
        body.secret,
        caller(req),
      );
      return { changed: true };
    });

    /** Who am I, and which schools and roles can I switch between? */
    app.get('/me', async (req) => {
      const s = requireSession(req);
      const [user, memberships, platformRole] = await Promise.all([
        service.profile(s.userId),
        service.memberships(s.userId),
        service.platformRole(s.userId),
      ]);
      return {
        user,
        memberships,
        platformRole,
        currentSchoolId: req.auth?.schoolId ?? null,
        identityNumbers: app.identityNumbers,
      };
    });
  };
}
