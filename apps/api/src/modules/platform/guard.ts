import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { eq, platformAdmin } from '@attloc/db';

export type PlatformRole = 'owner' | 'support';

/** Attloc's own Super Admins (platform_admin rows): owners change, support staff look. */
export function platformGuards(app: FastifyInstance) {
  async function roleOf(req: FastifyRequest): Promise<PlatformRole | null> {
    if (!req.session) return null;
    const [a] = await app.platformDb
      .select({ role: platformAdmin.role })
      .from(platformAdmin)
      .where(eq(platformAdmin.userId, req.session.userId));
    return a?.role ?? null;
  }
  const guard = (roles: PlatformRole[]) => async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.session) {
      return reply.code(401).send({ error: 'not_signed_in', message: 'Please sign in.' });
    }
    const role = await roleOf(req);
    if (!role || !roles.includes(role)) {
      return reply
        .code(403)
        .send({ error: 'forbidden', message: 'Only Attloc Super Admins can do this.' });
    }
  };
  return {
    roleOf,
    view: { preHandler: guard(['owner', 'support']) },
    change: { preHandler: guard(['owner']) },
  };
}
