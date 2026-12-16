import type { FastifyInstance } from 'fastify';
import {
  and,
  auditLog,
  countedStudents,
  creditBalance,
  creditEntry,
  creditPack,
  currentPlan,
  desc,
  eq,
  gte,
  invoice,
  isNull,
  lte,
  or,
  sellCreditPack,
} from '@attloc/db';
import { AppError } from '../../errors.js';
import { idParam } from '../setup/common.js';
import { authOf, requireRole } from '../../auth.js';
import { inSchool } from '../../context.js';
import { todayIst } from '../fees/util.js';
import { GST_PERCENT, gstRegistered } from './invoices.js';
import { registerBillingOnline } from './online.js';
import { openOffers, priceList } from './plan.js';

/** Settings > Plan and billing (WBS 1.4.7). */
export async function billingRoutes(app: FastifyInstance) {
  registerBillingOnline(app);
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
        // Prices include GST (CHG-20); it is shown on invoices once Attloc is GST-registered.
        gstPercent: gstRegistered(app.seller) ? GST_PERCENT : 0,
        credits: await creditBalance(tx, auth.schoolId, today),
        creditPacks: await tx
          .select()
          .from(creditPack)
          .where(
            and(
              eq(creditPack.status, 'active'),
              lte(creditPack.validFrom, today),
              or(isNull(creditPack.validTo), gte(creditPack.validTo, today)),
            ),
          )
          .orderBy(creditPack.credits),
      };
    }),
  );

  /** Message credits: what came in and what went out, newest first (FR-NOT-07). */
  app.get('/billing/credits', { preHandler: requireRole(['admin', 'accountant']) }, async (req) =>
    inSchool(app, req, async (tx) => {
      const auth = authOf(req);
      return {
        balance: await creditBalance(tx, auth.schoolId, todayIst()),
        lots: await tx
          .select()
          .from(creditEntry)
          .where(
            and(
              eq(creditEntry.schoolId, auth.schoolId),
              or(
                eq(creditEntry.kind, 'bundle'),
                eq(creditEntry.kind, 'topup'),
                eq(creditEntry.kind, 'grant'),
              ),
            ),
          )
          .orderBy(desc(creditEntry.at))
          .limit(50),
      };
    }),
  );

  /**
   * An Admin orders a top-up pack: Attloc issues the invoice now and the credits arrive when
   * it is paid (bank transfer or UPI until online payment, FR-BIL-02, is live).
   */
  app.post(
    '/billing/credit-packs/:id/order',
    { preHandler: requireRole(['admin']) },
    async (req, reply) => {
      const { id } = idParam.parse(req.params);
      const auth = authOf(req);
      const p = await currentPlan(app.platformDb, auth.schoolId, todayIst());
      if (!p.isPro) {
        throw new AppError(402, 'plan_limit', 'Message credits are for Pro plans. Upgrade first.');
      }
      const inv = await app.platformDb.transaction(async (tx) => {
        const i = await sellCreditPack(tx, app.seller, {
          schoolId: auth.schoolId,
          packId: id,
          today: todayIst(),
          userId: auth.userId,
        });
        await tx.insert(auditLog).values({
          schoolId: auth.schoolId,
          actorUserId: auth.userId,
          action: 'create',
          entity: 'invoice',
          entityId: i.id,
          changes: { kind: 'credits', invoiceNo: i.invoiceNo },
          ip: req.ip,
        });
        return i;
      });
      return reply.code(201).send(inv);
    },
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
