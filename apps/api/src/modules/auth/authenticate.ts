import type { FastifyRequest } from 'fastify';
import type { Auth } from '../../auth.js';
import { SESSION_COOKIE } from './routes.js';
import type { AuthService } from './service.js';

/** The session token: a Bearer header from the Android app, or the web app's cookie. */
export function tokenOf(req: FastifyRequest): string | null {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) return header.slice(7).trim() || null;
  return req.cookies?.[SESSION_COOKIE] ?? null;
}

/**
 * Resolve the signed-in person and the school they are acting in.
 * The client names the school with the x-school-id header (the school switcher);
 * a person in only one school needs no header. Roles always come from the database.
 */
export function sessionAuthenticate(service: AuthService) {
  return async (req: FastifyRequest): Promise<Auth | null> => {
    const token = tokenOf(req);
    req.session = token ? await service.resolveSession(token) : null;
    if (!req.session) return null;

    const memberships = await service.memberships(req.session.userId);
    const wanted = req.headers['x-school-id'];
    const m =
      typeof wanted === 'string'
        ? memberships.find((x) => x.schoolId === wanted)
        : memberships.length === 1
          ? memberships[0]
          : undefined;
    if (!m) return null;
    return {
      userId: req.session.userId,
      schoolId: m.schoolId,
      membershipId: m.membershipId,
      roles: m.roles,
    };
  };
}
