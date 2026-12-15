import type { FastifyInstance } from 'fastify';
import { countedStudents, currentPlan } from '@attloc/db';
import { authOf, requireRole } from '../../auth.js';
import { inSchool } from '../../context.js';
import { todayIst } from '../fees/util.js';
import { openOffers, priceList } from './plan.js';

/** Settings > Plan and billing (WBS 1.4.7). */
export async function billingRoutes(app: FastifyInstance) {
  app.get('/billing/plan', { preHandler: requireRole(['admin', 'accountant']) }, async (req) =>
    inSchool(app, req, async (tx) => {
      const auth = authOf(req);
      const today = todayIst();
      const current = await currentPlan(tx, auth.schoolId, today);
      return {
        current,
        students: await countedStudents(tx, auth.schoolId),
        plans: await priceList(tx, today),
        offers: await openOffers(tx, today),
      };
    }),
  );
}
