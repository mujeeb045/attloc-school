import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  auditLog,
  billingPayment,
  countedStudents,
  currentPlan,
  desc,
  eq,
  invoice,
  school,
  schoolSubscription,
} from '@attloc/db';
import { AppError, badRequest } from '../../errors.js';
import { changePlan } from '../billing/invoices.js';
import { todayIst } from '../fees/util.js';
import { idParam, isoDate } from '../setup/common.js';
import { platformGuards } from './guard.js';

/*
 * Super Admin school details (FR-BIL-07 design detail, FR-ACC-07): every school's plan,
 * change plan with an invoice, and record a payment received outside the app (bank
 * transfer or UPI) until online payment (FR-BIL-02) is live.
 */

const planChange = z.object({
  planCode: z.string(),
  startsOn: isoDate,
  coupon: z
    .string()
    .trim()
    .toUpperCase()
    .optional()
    .transform((v) => v || null),
  reason: z.string().trim().min(3).max(500),
});

const paymentInput = z.object({
  mode: z.enum(['bank_transfer', 'upi', 'cheque', 'cash']),
  reference: z.string().trim().max(100).optional(),
  paidOn: isoDate,
});

export async function platformSchoolRoutes(app: FastifyInstance) {
  const db = app.platformDb;
  const { view, change } = platformGuards(app);

  app.get('/platform/schools', view, async () => {
    const today = todayIst();
    const schools = await db.select().from(school).orderBy(school.name);
    return Promise.all(
      schools.map(async (s) => ({
        id: s.id,
        name: s.name,
        city: s.city,
        status: s.status,
        createdAt: s.createdAt,
        plan: await currentPlan(db, s.id, today),
        students: await countedStudents(db, s.id),
      })),
    );
  });

  app.get('/platform/schools/:id', view, async (req) => {
    const { id } = idParam.parse(req.params);
    const [s] = await db.select().from(school).where(eq(school.id, id));
    if (!s) throw new AppError(404, 'not_found', 'School not found.');
    const [subscriptions, invoices] = await Promise.all([
      db
        .select()
        .from(schoolSubscription)
        .where(eq(schoolSubscription.schoolId, id))
        .orderBy(desc(schoolSubscription.startsOn)),
      db.select().from(invoice).where(eq(invoice.schoolId, id)).orderBy(desc(invoice.issuedOn)),
    ]);
    return {
      school: s,
      plan: await currentPlan(db, id, todayIst()),
      students: await countedStudents(db, id),
      subscriptions,
      invoices,
    };
  });

  /** Move a school to a Pro plan from a date and issue its invoice. */
  app.post('/platform/schools/:id/plan', change, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const input = planChange.parse(req.body);
    if (input.startsOn < todayIst()) throw badRequest('A plan can start today or later.');
    const userId = req.session!.userId;
    const result = await db.transaction(async (tx) => {
      const r = await changePlan(tx, app.seller, {
        schoolId: id,
        planCode: input.planCode,
        startsOn: input.startsOn,
        today: todayIst(),
        coupon: input.coupon,
        userId,
        note: input.reason,
      });
      await tx.insert(auditLog).values({
        schoolId: id,
        actorUserId: userId,
        action: 'update',
        entity: 'school_subscription',
        entityId: r.kind === 'invoiced' ? r.subscription.id : id,
        changes: {
          plan: input.planCode,
          from: input.startsOn,
          result: r.kind,
          reason: input.reason,
        },
        ip: req.ip,
      });
      return r;
    });
    return reply.code(result.kind === 'invoiced' ? 201 : 200).send(result);
  });

  /** A payment for an invoice received outside the app. */
  app.post('/platform/invoices/:id/payments', change, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const input = paymentInput.parse(req.body);
    const userId = req.session!.userId;
    const row = await db.transaction(async (tx) => {
      const [inv] = await tx.select().from(invoice).where(eq(invoice.id, id)).for('update');
      if (!inv) throw new AppError(404, 'not_found', 'Invoice not found.');
      if (inv.status !== 'issued') throw badRequest('This invoice is not waiting for payment.');
      const [p] = await tx
        .insert(billingPayment)
        .values({
          schoolId: inv.schoolId,
          invoiceId: inv.id,
          mode: input.mode,
          reference: input.reference ?? null,
          amountPaise: inv.totalPaise,
          paidOn: input.paidOn,
          status: 'paid',
          createdBy: userId,
          updatedBy: userId,
        })
        .returning();
      await tx
        .update(invoice)
        .set({ status: 'paid', paidOn: input.paidOn, updatedAt: new Date(), updatedBy: userId })
        .where(eq(invoice.id, inv.id));
      await tx.insert(auditLog).values({
        schoolId: inv.schoolId,
        actorUserId: userId,
        action: 'create',
        entity: 'billing_payment',
        entityId: p!.id,
        changes: { invoiceNo: inv.invoiceNo, ...input },
        ip: req.ip,
      });
      return p!;
    });
    return reply.code(201).send(row);
  });
}
