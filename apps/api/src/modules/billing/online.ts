import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  and,
  auditLog,
  billingPayment,
  changePlan,
  eq,
  FakeGateway,
  invoice,
  settleInvoice,
  type Db,
} from '@attloc/db';
import { authOf, requireRole } from '../../auth.js';
import { AppError, badRequest, notFound } from '../../errors.js';
import { todayIst } from '../fees/util.js';
import { idParam } from '../setup/common.js';

/*
 * A school upgrading and paying Attloc online (FR-BIL-02). An Admin picks a Pro plan: the
 * plan starts today with its invoice (as when Attloc switches it, due in 15 days), and any
 * unpaid invoice can be paid online. The money goes to Attloc's own gateway account.
 * Invoices and payments are Attloc's records, so these routes write through the platform
 * connection, always for the caller's own school.
 */

const ADMIN = { preHandler: requireRole(['admin']) };
const OFFICE = { preHandler: requireRole(['admin', 'accountant']) };

/** Mark an online payment paid and its invoice settled, exactly once. */
export async function settleBillingPayment(db: Db, paymentRowId: string, gatewayPaymentId: string) {
  return db.transaction(async (tx) => {
    const [p] = await tx
      .select()
      .from(billingPayment)
      .where(eq(billingPayment.id, paymentRowId))
      .for('update');
    if (!p) return null;
    if (p.status === 'paid') return p;
    const [inv] = await tx.select().from(invoice).where(eq(invoice.id, p.invoiceId)).for('update');
    const paidOn = todayIst();
    const [done] = await tx
      .update(billingPayment)
      .set({
        status: 'paid',
        gatewayPaymentId,
        reference: gatewayPaymentId,
        paidOn,
        updatedAt: new Date(),
      })
      .where(eq(billingPayment.id, p.id))
      .returning();
    if (inv && inv.status === 'issued') {
      await tx
        .update(invoice)
        .set({ status: 'paid', paidOn, updatedAt: new Date() })
        .where(eq(invoice.id, inv.id));
      await settleInvoice(tx, inv.id, paidOn, p.createdBy!);
    }
    await tx.insert(auditLog).values({
      schoolId: p.schoolId,
      actorUserId: p.createdBy,
      action: 'create',
      entity: 'billing_payment',
      entityId: p.id,
      changes: { online: true, invoiceId: p.invoiceId, gatewayPaymentId },
    });
    return done!;
  });
}

export function registerBillingOnline(app: FastifyInstance) {
  const db = app.platformDb;

  /** Upgrade (or move up) from today; moving down waits for renewal, as for Attloc. */
  app.post('/billing/upgrade', ADMIN, async (req, reply) => {
    const input = z
      .object({
        planCode: z.string(),
        coupon: z
          .string()
          .trim()
          .toUpperCase()
          .optional()
          .transform((v) => v || null),
      })
      .parse(req.body);
    const auth = authOf(req);
    const result = await db.transaction(async (tx) => {
      const r = await changePlan(tx, app.seller, {
        schoolId: auth.schoolId,
        planCode: input.planCode,
        startsOn: todayIst(),
        today: todayIst(),
        coupon: input.coupon,
        userId: auth.userId,
        note: 'Chosen by the school',
      });
      await tx.insert(auditLog).values({
        schoolId: auth.schoolId,
        actorUserId: auth.userId,
        action: 'update',
        entity: 'school_subscription',
        entityId: r.kind === 'invoiced' ? r.subscription.id : auth.schoolId,
        changes: { plan: input.planCode, by: 'school', result: r.kind },
        ip: req.ip,
      });
      return r;
    });
    return reply.code(result.kind === 'invoiced' ? 201 : 200).send(result);
  });

  /** Start paying one of the school's unpaid invoices online. */
  app.post('/billing/invoices/:id/pay', OFFICE, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const auth = authOf(req);
    const [inv] = await db
      .select()
      .from(invoice)
      .where(and(eq(invoice.id, id), eq(invoice.schoolId, auth.schoolId)));
    if (!inv) throw notFound('Invoice');
    if (inv.status !== 'issued' || inv.kind === 'credit_note') {
      throw badRequest('This invoice is not waiting for payment.');
    }
    if (app.gateway.name === 'none') {
      throw new AppError(
        409,
        'not_available',
        'Online payment is not set up yet. Please pay by bank transfer.',
      );
    }
    const g = await app.gateway.createOrder({
      amountPaise: inv.totalPaise,
      receipt: inv.invoiceNo,
      notes: { schoolId: auth.schoolId, invoiceNo: inv.invoiceNo },
      accountId: null,
    });
    const [p] = await db
      .insert(billingPayment)
      .values({
        schoolId: auth.schoolId,
        invoiceId: inv.id,
        mode: 'online',
        gatewayOrderId: g.orderId,
        amountPaise: inv.totalPaise,
        paidOn: todayIst(),
        status: 'pending',
        createdBy: auth.userId,
        updatedBy: auth.userId,
      })
      .returning();
    return reply
      .code(201)
      .send({ paymentId: p!.id, totalPaise: inv.totalPaise, checkout: g.checkout });
  });

  const mine = async (paymentId: string, schoolId: string) => {
    const [p] = await db
      .select()
      .from(billingPayment)
      .where(and(eq(billingPayment.id, paymentId), eq(billingPayment.schoolId, schoolId)));
    if (!p || !p.gatewayOrderId) throw notFound('Payment');
    return p;
  };

  app.post('/billing/payments/confirm', OFFICE, async (req) => {
    const input = z
      .object({
        paymentId: z.uuid(),
        gatewayPaymentId: z.string().min(3).max(100),
        signature: z.string().min(10).max(200),
      })
      .parse(req.body);
    const p = await mine(input.paymentId, authOf(req).schoolId);
    const ok = app.gateway.verifyPayment({
      orderId: p.gatewayOrderId!,
      paymentId: input.gatewayPaymentId,
      signature: input.signature,
    });
    if (!ok) throw new AppError(400, 'bad_signature', 'This payment could not be confirmed.');
    const done = await settleBillingPayment(db, p.id, input.gatewayPaymentId);
    return { status: done!.status, invoiceId: p.invoiceId };
  });

  /** The test checkout's Pay button for school payments (test gateway only). */
  app.post('/billing/test-gateway/:id', OFFICE, async (req) => {
    const { id } = idParam.parse(req.params);
    if (!(app.gateway instanceof FakeGateway)) throw notFound('Test checkout');
    const p = await mine(id, authOf(req).schoolId);
    return app.gateway.pay(p.gatewayOrderId!);
  });
}
