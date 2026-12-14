import type { FastifyReply, FastifyRequest } from 'fastify';

export type MemberRole = 'admin' | 'accountant' | 'teacher' | 'parent';

/** Who is calling, and for which school. Filled in by sign-in (WBS 1.4.2). */
export interface Auth {
  userId: string;
  schoolId: string;
  membershipId: string;
  roles: MemberRole[];
}

/**
 * Turns a request into an Auth, or null when it is not signed in.
 * Until sign-in is built (WBS 1.4.2) the server passes one that always answers null,
 * so every school route answers 401. Tests pass their own.
 */
export type Authenticate = (req: FastifyRequest) => Promise<Auth | null>;

export const notSignedIn: Authenticate = async () => null;

declare module 'fastify' {
  interface FastifyRequest {
    auth: Auth | null;
  }
}

export const STAFF: readonly MemberRole[] = ['admin', 'accountant', 'teacher'];
export const ADMIN: readonly MemberRole[] = ['admin'];

/** Route guard: signed in, and holding at least one of the given roles in this school. */
export function requireRole(allowed: readonly MemberRole[]) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.auth) {
      if (req.session) {
        return reply
          .code(403)
          .send({ error: 'no_school', message: 'Choose one of your schools first.' });
      }
      return reply.code(401).send({ error: 'not_signed_in', message: 'Please sign in.' });
    }
    if (!req.auth.roles.some((r) => allowed.includes(r))) {
      return reply
        .code(403)
        .send({ error: 'forbidden', message: 'Your role does not allow this.' });
    }
  };
}

/** For handlers behind requireRole: the auth is always set there. */
export function authOf(req: FastifyRequest): Auth {
  if (!req.auth) throw new Error('authOf used on a route without requireRole');
  return req.auth;
}
