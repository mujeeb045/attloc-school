import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  and,
  auditLog,
  billingPayment,
  gt,
  gte,
  inArray,
  message,
  sql,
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
import {
  addCreditLot,
  cancelInvoice,
  creditBalance,
  issueCreditNote,
  sellCreditPack,
  settleInvoice,
} from '@attloc/db';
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

  /** Super Admin dashboard (FR-DSH-04): schools by plan, conversions, MRR, message volume. */
  app.get('/platform/dashboard', view, async () => {
    const today = todayIst();
    const monthStart = `${today.slice(0, 7)}-01`;
    const schools = await db
      .select({ id: school.id })
      .from(school)
      .where(sql`${school.status} <> 'deleted'`);
    const byPlan: Record<string, { name: string; schools: number; trial: number }> = {};
    let mrrPaise = 0;
    for (const s of schools) {
      const p = await currentPlan(db, s.id, today);
      const row = (byPlan[p.code] ??= { name: p.name, schools: 0, trial: 0 });
      row.schools += 1;
      if (p.status === 'trial') row.trial += 1;
      if (p.status === 'active' && p.subscriptionId) {
        const [sub] = await db
          .select({
            price: schoolSubscription.pricePaise,
            discount: schoolSubscription.discountPaise,
          })
          .from(schoolSubscription)
          .where(eq(schoolSubscription.id, p.subscriptionId));
        if (sub) mrrPaise += Math.round((sub.price - sub.discount) / 12);
      }
    }
    // Conversion: schools that had a trial and later paid for a plan.
    const [conv] = await db
      .select({
        trialled: sql<number>`count(distinct ${schoolSubscription.schoolId}) filter (where ${schoolSubscription.source} = 'trial')`,
        paid: sql<number>`count(distinct ${schoolSubscription.schoolId}) filter (where ${schoolSubscription.pricePaise} > 0 and ${schoolSubscription.schoolId} in (select school_id from school_subscription where source = 'trial'))`,
      })
      .from(schoolSubscription);
    const messages = await db
      .select({ channel: message.channel, count: sql<number>`count(*)::int` })
      .from(message)
      .where(
        and(
          inArray(message.status, ['sent', 'delivered']),
          gte(message.sentAt, new Date(`${monthStart}T00:00:00+05:30`)),
        ),
      )
      .groupBy(message.channel);
    const [newSchools] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(school)
      .where(gt(school.createdAt, new Date(`${monthStart}T00:00:00+05:30`)));
    return {
      month: today.slice(0, 7),
      schools: schools.length,
      newThisMonth: newSchools?.count ?? 0,
      byPlan: Object.entries(byPlan).map(([code, v]) => ({ code, ...v })),
      trialled: Number(conv?.trialled ?? 0),
      convertedFromTrial: Number(conv?.paid ?? 0),
      mrrPaise,
      messagesThisMonth: Object.fromEntries(messages.map((m) => [m.channel, m.count])),
      smsBackupToday: await app.smsBackupToday(),
    };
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
      credits: await creditBalance(db, id, todayIst()),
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
      await settleInvoice(tx, inv.id, input.paidOn, userId);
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

  const correction = z.object({
    reason: z.string().trim().min(3).max(300),
    endPlan: z.boolean().default(false),
  });
  const audited = (
    tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
    req: { ip: string; session?: { userId: string } | null },
    schoolId: string | null,
    action: 'cancel' | 'create' | 'update',
    entity: string,
    entityId: string,
    changes: object,
  ) =>
    tx.insert(auditLog).values({
      schoolId,
      actorUserId: req.session!.userId,
      action,
      entity,
      entityId,
      changes,
      ip: req.ip,
    });

  /** Unpaid invoice issued by mistake: cancel it (optionally ending its plan year). */
  app.post('/platform/invoices/:id/cancel', change, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = correction.parse(req.body);
    return db.transaction(async (tx) => {
      const inv = await cancelInvoice(tx, {
        invoiceId: id,
        ...input,
        today: todayIst(),
        userId: req.session!.userId,
      });
      await audited(tx, req, inv.schoolId, 'cancel', 'invoice', id, {
        invoiceNo: inv.invoiceNo,
        ...input,
      });
      return { id, status: 'cancelled' };
    });
  });

  /** Paid invoice: correct it with a full credit note (optionally ending its plan year). */
  app.post('/platform/invoices/:id/credit-note', change, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const input = correction.parse(req.body);
    const note = await db.transaction(async (tx) => {
      const n = await issueCreditNote(tx, {
        invoiceId: id,
        ...input,
        today: todayIst(),
        userId: req.session!.userId,
      });
      await audited(tx, req, n.schoolId, 'create', 'credit_note', n.id, { corrects: id, ...input });
      return n;
    });
    return reply.code(201).send(note);
  });

  /** Attloc's gift of message credits (FR-BIL-07 school details: grant credits). */
  app.post('/platform/schools/:id/credits/grant', change, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const input = z
      .object({
        credits: z.number().int().min(1).max(100_000),
        months: z.number().int().min(1).max(12).default(12),
        reason: z.string().trim().min(3).max(300),
      })
      .parse(req.body);
    const lot = await db.transaction(async (tx) => {
      const [s] = await tx.select({ id: school.id }).from(school).where(eq(school.id, id));
      if (!s) throw new AppError(404, 'not_found', 'School not found.');
      const l = await addCreditLot(tx, {
        schoolId: id,
        kind: 'grant',
        credits: input.credits,
        from: todayIst(),
        months: input.months,
        note: input.reason,
        userId: req.session!.userId,
      });
      await audited(tx, req, id, 'create', 'credit_entry', l.id, input);
      return l;
    });
    return reply.code(201).send(lot);
  });

  /** Sell a top-up pack: issues the invoice; credits arrive when it is paid. */
  app.post('/platform/schools/:id/credit-packs', change, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { packId } = z.object({ packId: z.uuid() }).parse(req.body);
    const inv = await db.transaction(async (tx) => {
      const i = await sellCreditPack(tx, app.seller, {
        schoolId: id,
        packId,
        today: todayIst(),
        userId: req.session!.userId,
      });
      await audited(tx, req, id, 'create', 'invoice', i.id, { kind: 'credits', packId });
      return i;
    });
    return reply.code(201).send(inv);
  });

  /** Suspend a school (no one can sign in to it) or bring it back. Data is kept. */
  app.post('/platform/schools/:id/status', change, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = z
      .object({
        status: z.enum(['active', 'suspended']),
        reason: z.string().trim().min(3).max(300),
      })
      .parse(req.body);
    return db.transaction(async (tx) => {
      const [s] = await tx.select().from(school).where(eq(school.id, id)).for('update');
      if (!s) throw new AppError(404, 'not_found', 'School not found.');
      if (!['active', 'suspended'].includes(s.status)) {
        throw badRequest('This school is being deleted.');
      }
      if (s.status === input.status) throw badRequest(`The school is already ${input.status}.`);
      await tx
        .update(school)
        .set({ status: input.status, updatedAt: new Date() })
        .where(eq(school.id, id));
      await audited(tx, req, id, 'update', 'school', id, {
        status: input.status,
        reason: input.reason,
      });
      return { id, status: input.status };
    });
  });
}
