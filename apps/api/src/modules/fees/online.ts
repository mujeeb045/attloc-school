import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  and,
  auditLog,
  billingPayment,
  convenienceFee,
  schoolGatewayCharge,
  currentPlan,
  desc,
  eq,
  FakeGateway,
  GATEWAY_RATE_BPS,
  gte,
  inArray,
  lte,
  paymentOrder,
  paymentSetting,
  receipt,
  sql,
  student,
  studentDue,
  withSchool,
  type Tx,
} from '@attloc/db';
import { authOf, requireRole } from '../../auth.js';
import { audit, inSchool, stamp } from '../../context.js';
import { AppError, badRequest, notFound } from '../../errors.js';
import { settleBillingPayment } from '../billing/online.js';
import { assertMine } from '../parent/routes.js';
import { idParam, isoDate } from '../setup/common.js';
import { recordFeePayment } from './payments.js';
import { OFFICE } from './structures.js';
import { upiAvailability } from './upi.js';
import { todayIst } from './util.js';

/*
 * Online fee payment (FR-FEE-10/11, CHG-19, Pro). The parent chooses dues and a way to pay;
 * we create a gateway order for the exact amount; the payment is recorded (receipt, ledger,
 * confirmation) only when the gateway's signature checks out, once, whichever of the
 * parent's browser or the gateway's webhook arrives first.
 */

const PARENT = { preHandler: requireRole(['parent']) };
const method = z.enum(['upi', 'card', 'netbanking']);

async function settingsOf(tx: Tx, schoolId: string) {
  const [s] = await tx.select().from(paymentSetting).where(eq(paymentSetting.schoolId, schoolId));
  return {
    onlineOn: s?.onlineOn ?? false,
    feeBearer: s?.feeBearer ?? ('school' as const),
    gatewayAccountId: s?.gatewayAccountId ?? null,
    upiId: s?.upiId ?? null,
    upiPayeeName: s?.upiPayeeName ?? null,
  };
}

/** Can this school take fees online today? Returns the reason if not. */
async function availability(app: FastifyInstance, tx: Tx, schoolId: string) {
  const s = await settingsOf(tx, schoolId);
  if (!(await currentPlan(tx, schoolId, todayIst())).isPro) {
    return {
      ok: false as const,
      reason: 'Online payment is not available. Please pay at the school office.',
      s,
    };
  }
  if (
    !app.feesByGateway ||
    app.gateway.name === 'none' ||
    !s.onlineOn ||
    (app.gateway.name !== 'fake' && !s.gatewayAccountId)
  ) {
    return { ok: false as const, reason: 'The school does not take fees online yet.', s };
  }
  return { ok: true as const, s };
}

type Order = typeof paymentOrder.$inferSelect;

/**
 * Record a gateway-confirmed payment, exactly once. If the dues changed after the order was
 * made (say the office took cash meanwhile), the money is applied oldest dues first; if even
 * that cannot be done the order is marked for the office to sort out.
 */
async function settle(app: FastifyInstance, order: Order, gatewayPaymentId: string) {
  return withSchool(app.db, { schoolId: order.schoolId, userId: order.userId }, async (tx) => {
    const [o] = await tx
      .select()
      .from(paymentOrder)
      .where(eq(paymentOrder.id, order.id))
      .for('update');
    if (o!.status === 'paid') return o!;
    const base = {
      schoolId: o!.schoolId,
      userId: o!.userId,
      studentId: o!.studentId,
      amountPaise: o!.amountPaise,
      mode: 'online' as const,
      paidOn: todayIst(),
      reference: gatewayPaymentId,
      convenienceFeePaise: o!.convenienceFeePaise,
      paymentOrderId: o!.id,
    };
    let result: { paymentId: string } | null = null;
    let error: string | null = null;
    for (const allocations of [o!.allocations, undefined]) {
      try {
        result = await tx.transaction((sp) => recordFeePayment(sp, { ...base, allocations }));
        break;
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        error = e.message;
      }
    }
    const [done] = await tx
      .update(paymentOrder)
      .set({
        status: 'paid',
        gatewayPaymentId,
        paidAt: new Date(),
        paymentId: result?.paymentId ?? null,
        error: result ? null : `Paid but not applied: ${error}`,
        updatedAt: new Date(),
      })
      .where(eq(paymentOrder.id, o!.id))
      .returning();
    await tx.insert(auditLog).values({
      schoolId: o!.schoolId,
      actorUserId: o!.userId,
      action: 'create',
      entity: 'payment_order',
      entityId: o!.id,
      changes: { paid: o!.totalPaise, gatewayPaymentId, applied: !!result },
    });
    return done!;
  });
}

async function receiptOf(app: FastifyInstance, o: Order) {
  if (!o.paymentId) return { receiptId: null, receiptNo: null, error: o.error };
  return withSchool(app.db, { schoolId: o.schoolId, userId: o.userId }, async (tx) => {
    const [r] = await tx.select().from(receipt).where(eq(receipt.paymentId, o.paymentId!));
    return { receiptId: r?.id ?? null, receiptNo: r?.displayNo ?? null, error: null };
  });
}

export function registerOnlinePayments(app: FastifyInstance) {
  /* ---- School settings: Settings > Plan and billing > Online fee payments ---- */

  app.get('/payment-settings', { preHandler: OFFICE }, async (req) =>
    inSchool(app, req, async (tx) => {
      const { schoolId } = authOf(req);
      return {
        ...(await settingsOf(tx, schoolId)),
        isPro: (await currentPlan(tx, schoolId, todayIst())).isPro,
        gateway: app.gateway.name,
        feesByGateway: app.feesByGateway,
        ratesBps: GATEWAY_RATE_BPS,
      };
    }),
  );

  app.put('/payment-settings', { preHandler: requireRole(['admin']) }, async (req) => {
    const input = z
      .object({
        onlineOn: z.boolean(),
        feeBearer: z.enum(['school', 'parents', 'parents_cards_only']),
        gatewayAccountId: z.string().trim().max(60).nullable().optional(),
      })
      .parse(req.body);
    return inSchool(app, req, async (tx) => {
      const { schoolId } = authOf(req);
      const values = { ...input, gatewayAccountId: input.gatewayAccountId || null };
      await tx
        .insert(paymentSetting)
        .values({ schoolId, ...values, ...stamp(req, 'create') })
        .onConflictDoUpdate({
          target: paymentSetting.schoolId,
          set: { ...values, ...stamp(req, 'update') },
        });
      await audit(tx, req, 'update', 'payment_setting', schoolId, values);
      return settingsOf(tx, schoolId);
    });
  });

  /** Fees > Online payments check: every online order and what became of it. */
  app.get('/online-payments', { preHandler: OFFICE }, async (req) => {
    const q = z.object({ from: isoDate.optional(), to: isoDate.optional() }).parse(req.query);
    return inSchool(app, req, async (tx) => {
      const rows = await tx
        .select({
          id: paymentOrder.id,
          createdAt: paymentOrder.createdAt,
          paidAt: paymentOrder.paidAt,
          status: paymentOrder.status,
          error: paymentOrder.error,
          amountPaise: paymentOrder.amountPaise,
          convenienceFeePaise: paymentOrder.convenienceFeePaise,
          gatewayFeePaise: paymentOrder.gatewayFeePaise,
          totalPaise: paymentOrder.totalPaise,
          method: paymentOrder.method,
          gatewayPaymentId: paymentOrder.gatewayPaymentId,
          studentId: paymentOrder.studentId,
          studentName: sql<string>`trim(${student.firstName} || ' ' || coalesce(${student.lastName}, ''))`,
          receiptId: receipt.id,
          receiptNo: receipt.displayNo,
        })
        .from(paymentOrder)
        .innerJoin(student, eq(student.id, paymentOrder.studentId))
        .leftJoin(receipt, eq(receipt.paymentId, paymentOrder.paymentId))
        .where(
          and(
            q.from
              ? gte(sql`(${paymentOrder.createdAt} at time zone 'Asia/Kolkata')::date`, q.from)
              : undefined,
            q.to
              ? lte(sql`(${paymentOrder.createdAt} at time zone 'Asia/Kolkata')::date`, q.to)
              : undefined,
          ),
        )
        .orderBy(desc(paymentOrder.createdAt))
        .limit(500);
      return { orders: rows };
    });
  });

  /* ---- Parents ---- */

  /** What a parent can pay online for a child, and what it costs by each way of paying. */
  app.get('/parent/children/:id/pay', PARENT, async (req) => {
    const { id } = idParam.parse(req.params);
    return inSchool(app, req, async (tx) => {
      const auth = authOf(req);
      await assertMine(tx, auth, id);
      const a = await availability(app, tx, auth.schoolId);
      const dues = await tx
        .select()
        .from(studentDue)
        .where(and(eq(studentDue.studentId, id), inArray(studentDue.status, ['open', 'part_paid'])))
        .orderBy(studentDue.dueOn);
      const u = await upiAvailability(tx, auth.schoolId);
      return {
        available: a.ok,
        reason: a.ok ? null : a.reason,
        /** Direct UPI to the school (the way parents pay at launch). */
        upi: { available: u.ok, reason: u.ok ? null : u.reason, payeeName: u.s.payeeName },
        feeBearer: a.s.feeBearer,
        ratesBps: GATEWAY_RATE_BPS,
        dues: dues.map((d) => ({
          id: d.id,
          label: d.label,
          dueOn: d.dueOn,
          outstandingPaise: d.amountPaise + d.lateFeePaise - d.paidPaise - d.concessionPaise,
        })),
      };
    });
  });

  /** Start paying: makes the gateway order for the chosen dues in full. */
  app.post('/parent/children/:id/pay', PARENT, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const input = z.object({ dueIds: z.array(z.uuid()).min(1).max(50), method }).parse(req.body);
    const auth = authOf(req);
    const prepared = await inSchool(app, req, async (tx) => {
      await assertMine(tx, auth, id);
      const a = await availability(app, tx, auth.schoolId);
      if (!a.ok) throw new AppError(409, 'not_available', a.reason);
      const dues = await tx
        .select()
        .from(studentDue)
        .where(
          and(
            eq(studentDue.studentId, id),
            inArray(studentDue.id, input.dueIds),
            inArray(studentDue.status, ['open', 'part_paid']),
          ),
        );
      if (dues.length !== input.dueIds.length) {
        throw badRequest('Some of these fees are already paid. Please refresh.');
      }
      const allocations = dues.map((d) => ({
        studentDueId: d.id,
        amountPaise: d.amountPaise + d.lateFeePaise - d.paidPaise - d.concessionPaise,
      }));
      const amountPaise = allocations.reduce((t, x) => t + x.amountPaise, 0);
      if (amountPaise <= 0) throw badRequest('Nothing to pay.');
      const fee = convenienceFee(amountPaise, input.method, a.s.feeBearer);
      const charge = schoolGatewayCharge(amountPaise, input.method, a.s.feeBearer);
      return { allocations, amountPaise, fee, charge, accountId: a.s.gatewayAccountId };
    });
    const total = prepared.amountPaise + prepared.fee;
    const g = await app.gateway.createOrder({
      amountPaise: total,
      receipt: `fees-${id.slice(0, 8)}-${Date.now()}`,
      notes: { schoolId: auth.schoolId, studentId: id },
      accountId: prepared.accountId,
      transferPaise: prepared.amountPaise - prepared.charge,
    });
    const order = await inSchool(app, req, async (tx) => {
      const [o] = await tx
        .insert(paymentOrder)
        .values({
          schoolId: auth.schoolId,
          studentId: id,
          userId: auth.userId,
          allocations: prepared.allocations,
          amountPaise: prepared.amountPaise,
          convenienceFeePaise: prepared.fee,
          gatewayFeePaise: prepared.charge,
          totalPaise: total,
          method: input.method,
          gateway: app.gateway.name,
          gatewayOrderId: g.orderId,
          ...stamp(req, 'create'),
        })
        .returning();
      return o!;
    });
    return reply.code(201).send({
      orderId: order.id,
      amountPaise: order.amountPaise,
      convenienceFeePaise: order.convenienceFeePaise,
      totalPaise: order.totalPaise,
      checkout: g.checkout,
    });
  });

  /** The checkout came back: check the gateway's signature and record the payment. */
  app.post('/parent/payments/confirm', PARENT, async (req) => {
    const input = z
      .object({
        orderId: z.uuid(),
        gatewayPaymentId: z.string().min(3).max(100),
        signature: z.string().min(10).max(200),
      })
      .parse(req.body);
    const auth = authOf(req);
    const order = await inSchool(app, req, async (tx) => {
      const [o] = await tx
        .select()
        .from(paymentOrder)
        .where(and(eq(paymentOrder.id, input.orderId), eq(paymentOrder.userId, auth.userId)));
      return o;
    });
    if (!order) throw notFound('Payment');
    const ok = app.gateway.verifyPayment({
      orderId: order.gatewayOrderId,
      paymentId: input.gatewayPaymentId,
      signature: input.signature,
    });
    if (!ok) throw new AppError(400, 'bad_signature', 'This payment could not be confirmed.');
    return receiptOf(app, await settle(app, order, input.gatewayPaymentId));
  });

  /** The test checkout's Pay and Cancel buttons (test gateway only). */
  app.post('/parent/test-gateway/:id', PARENT, async (req) => {
    const { id } = idParam.parse(req.params);
    const { outcome } = z.object({ outcome: z.enum(['pay', 'fail']) }).parse(req.body);
    if (!(app.gateway instanceof FakeGateway)) throw notFound('Test checkout');
    const gw = app.gateway;
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const [o] = await tx
        .select()
        .from(paymentOrder)
        .where(and(eq(paymentOrder.id, id), eq(paymentOrder.userId, auth.userId)));
      if (!o) throw notFound('Payment');
      if (outcome === 'fail') {
        await tx
          .update(paymentOrder)
          .set({ status: 'failed', error: 'Cancelled at checkout', updatedAt: new Date() })
          .where(and(eq(paymentOrder.id, id), eq(paymentOrder.status, 'created')));
        return { failed: true };
      }
      return gw.pay(o.gatewayOrderId);
    });
  });

  /** Gateway webhook (no sign-in; signed by the gateway). Needs the raw body. */
  app.register(async (hook) => {
    hook.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) =>
      done(null, body),
    );
    hook.post('/public/gateway/webhook', async (req, reply) => {
      const sig = String(req.headers['x-razorpay-signature'] ?? '');
      const event = app.gateway.readWebhook(String(req.body ?? ''), sig);
      if (!event) return reply.code(400).send({ error: 'bad_signature' });
      if (!event.paid) return { ok: true };
      const [o] = await app.platformDb
        .select()
        .from(paymentOrder)
        .where(
          and(
            eq(paymentOrder.gateway, app.gateway.name),
            eq(paymentOrder.gatewayOrderId, event.orderId),
          ),
        );
      if (o) {
        await settle(app, o, event.paymentId);
        return { ok: true };
      }
      // Not a fee payment: perhaps the school paying Attloc's invoice.
      const [bp] = await app.platformDb
        .select({ id: billingPayment.id })
        .from(billingPayment)
        .where(eq(billingPayment.gatewayOrderId, event.orderId));
      if (!bp) return reply.code(404).send({ error: 'not_found' });
      await settleBillingPayment(app.platformDb, bp.id, event.paymentId);
      return { ok: true };
    });
  });
}
