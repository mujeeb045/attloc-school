import type { FastifyInstance, FastifyRequest } from 'fastify';
import { eq, userAccount } from '@attloc/db';
import { authOf } from './auth.js';
import { badRequest } from './errors.js';

/**
 * The login for a mobile number, created if new (staff invites, parents from guardian
 * mobiles, FR-ACC-06). Logins span schools, so this uses the platform role.
 */
export async function loginFor(
  app: FastifyInstance,
  req: FastifyRequest,
  mobile: string,
  displayName: string,
): Promise<string> {
  const [existing] = await app.platformDb
    .select({ id: userAccount.id, status: userAccount.status })
    .from(userAccount)
    .where(eq(userAccount.mobile, mobile));
  if (existing) {
    if (existing.status === 'disabled')
      throw badRequest('This mobile number is blocked from Attloc.');
    return existing.id;
  }
  const [created] = await app.platformDb
    .insert(userAccount)
    .values({ mobile, displayName, createdBy: authOf(req).userId })
    .onConflictDoNothing()
    .returning({ id: userAccount.id });
  if (created) return created.id;
  const [raced] = await app.platformDb
    .select({ id: userAccount.id })
    .from(userAccount)
    .where(eq(userAccount.mobile, mobile));
  return raced!.id;
}
