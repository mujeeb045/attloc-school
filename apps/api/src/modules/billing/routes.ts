import type { FastifyInstance } from 'fastify';
import { countedStudents, currentPlan, desc, eq, invoice } from '@attloc/db';
import { AppError } from '../../errors.js';
import { idParam } from '../setup/common.js';
import { authOf, requireRole } from '../../auth.js';
import { inSchool } from '../../context.js';
import { todayIst } from '../fees/util.js';
import { GST_PERCENT, gstRegistered } from './invoices.js';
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
        // Prices are before GST, which is added only once Attloc is GST-registered.
        gstPercent: gstRegistered(app.seller) ? GST_PERCENT : 0,
      };
    }),
  );

  /** The school's invoices from Attloc (FR-BIL-03). */
  app.get('/billing/invoices', { preHandler: requireRole(['admin', 'accountant']) }, async (req) =>
    inSchool(app, req, (tx) => tx.select().from(invoice).orderBy(desc(invoice.issuedOn))),
  );

  app.get(
    '/billing/invoices/:id',
    { preHandler: requireRole(['admin', 'accountant']) },
    async (req) => {
      const { id } = idParam.parse(req.params);
      return inSchool(app, req, async (tx) => {
        const [inv] = await tx.select().from(invoice).where(eq(invoice.id, id));
        if (!inv) throw new AppError(404, 'not_found', 'Invoice not found.');
        return inv;
      });
    },
  );
}
