import type { FastifyInstance, FastifyRequest } from 'fastify';
import { eq, inArray, userAccount } from '@attloc/db';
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

/** Logins for many mobiles at once (Excel imports), created where missing. */
export async function loginsFor(
  app: FastifyInstance,
  req: FastifyRequest,
  people: { mobile: string; name: string }[],
): Promise<Map<string, string>> {
  const byMobile = new Map(people.map((p) => [p.mobile, p.name]));
  const mobiles = [...byMobile.keys()];
  const result = new Map<string, string>();
  for (let i = 0; i < mobiles.length; i += 500) {
    const chunk = mobiles.slice(i, i + 500);
    const found = await app.platformDb
      .select({ id: userAccount.id, mobile: userAccount.mobile, status: userAccount.status })
      .from(userAccount)
      .where(inArray(userAccount.mobile, chunk));
    for (const f of found) {
      if (f.status === 'disabled') {
        throw badRequest(`The mobile number ${f.mobile} is blocked from Attloc.`);
      }
      result.set(f.mobile, f.id);
    }
    const missing = chunk.filter((m) => !result.has(m));
    if (missing.length > 0) {
      await app.platformDb
        .insert(userAccount)
        .values(
          missing.map((m) => ({
            mobile: m,
            displayName: byMobile.get(m)!,
            createdBy: authOf(req).userId,
          })),
        )
        .onConflictDoNothing();
      const added = await app.platformDb
        .select({ id: userAccount.id, mobile: userAccount.mobile })
        .from(userAccount)
        .where(inArray(userAccount.mobile, missing));
      for (const a of added) result.set(a.mobile, a.id);
    }
  }
  return result;
}
