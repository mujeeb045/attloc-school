import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  and,
  appInvite,
  eq,
  guardian,
  inArray,
  inviteLinksFrom,
  MAX_INVITES,
  optOutOfInvites,
  queueInvites,
  sql,
  syncInvites,
} from '@attloc/db';
import { authOf, requireRole } from '../../auth.js';
import { audit, inSchool, stamp } from '../../context.js';
import { badRequest } from '../../errors.js';
import { todayIst } from '../fees/util.js';

/*
 * Settings > Parent app invitations (FR-NOT-11): who is on the app, who is being invited,
 * who stopped them, and invitations held to send later. The parent's stop link works
 * without signing in.
 */
export function registerInvites(app: FastifyInstance) {
  const OFFICE = requireRole(['admin', 'accountant']);

  app.get('/parent-invites', { preHandler: OFFICE }, async (req) =>
    inSchool(app, req, async (tx) => {
      const auth = authOf(req);
      await syncInvites(tx, todayIst(), auth.schoolId);
      const rows = await tx
        .select({
          id: appInvite.id,
          status: appInvite.status,
          sentCount: appInvite.sentCount,
          lastSentAt: appInvite.lastSentAt,
          nextOn: appInvite.nextOn,
          name: guardian.name,
          mobile: guardian.mobile,
          children: sql<string>`(select string_agg(s.first_name, ', ' order by s.first_name)
            from student_guardian sg join student s on s.id = sg.student_id
            where sg.guardian_id = ${guardian.id} and s.status = 'active')`,
        })
        .from(appInvite)
        .innerJoin(guardian, eq(guardian.id, appInvite.guardianId))
        .orderBy(guardian.name);
      const count = (s: string) => rows.filter((r) => r.status === s).length;
      return {
        counts: {
          joined: count('joined'),
          inviting: count('inviting'),
          held: count('held'),
          exhausted: count('exhausted'),
          optedOut: count('opted_out'),
        },
        maxInvites: MAX_INVITES,
        people: rows.filter((r) => r.status !== 'joined'),
      };
    }),
  );

  /**
   * Send held invitations now, or one more to parents whose reminders ran out. Parents who
   * stopped invitations are never sent another.
   */
  app.post('/parent-invites/send', { preHandler: requireRole(['admin']) }, async (req) => {
    const { ids } = z.object({ ids: z.array(z.uuid()).min(1).max(2000) }).parse(req.body);
    const auth = authOf(req);
    const today = todayIst();
    return inSchool(app, req, async (tx) => {
      const rows = await tx
        .select()
        .from(appInvite)
        .where(and(inArray(appInvite.id, ids), inArray(appInvite.status, ['held', 'exhausted'])));
      if (rows.length === 0) throw badRequest('None of these can be sent an invitation.');
      for (const r of rows) {
        await tx
          .update(appInvite)
          .set({
            status: 'inviting',
            nextOn: today,
            // Exhausted: exactly one more message.
            sentCount: r.status === 'exhausted' ? MAX_INVITES - 1 : r.sentCount,
            ...stamp(req, 'update'),
          })
          .where(eq(appInvite.id, r.id));
      }
      const queued = await queueInvites(tx, today, inviteLinksFrom(process.env), auth.schoolId);
      await audit(tx, req, 'update', 'app_invite', auth.schoolId, { send: rows.length });
      return { sent: queued };
    });
  });

  /** The stop link in an invitation (no sign-in). */
  app.post('/public/invites/stop', async (req, reply) => {
    const { token } = z.object({ token: z.string().min(10).max(100) }).parse(req.body);
    const known = await optOutOfInvites(app.platformDb, token);
    if (!known) return reply.code(404).send({ error: 'not_found', message: 'Link not found.' });
    return { stopped: true };
  });
}
