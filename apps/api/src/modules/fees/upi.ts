import QRCode from 'qrcode';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  and,
  currentPlan,
  desc,
  eq,
  inArray,
  message,
  ne,
  payment,
  paymentSetting,
  receipt,
  school,
  sql,
  student,
  studentDue,
  upiPaymentClaim,
  type Tx,
} from '@attloc/db';
import { cleanUpiRef, UPI_ID, UPI_REF, upiPayLink } from '@attloc/shared';
import { authOf, requireRole } from '../../auth.js';
import { audit, inSchool, stamp } from '../../context.js';
import { AppError, badRequest, notFound } from '../../errors.js';
import { ownUpload, sendFile } from '../../uploads.js';
import { assertMine } from '../parent/routes.js';
import { idParam } from '../setup/common.js';
import { recordFeePayment } from './payments.js';
import { OFFICE } from './structures.js';
import { todayIst } from './util.js';

/*
 * Direct UPI fee payment (decided by Mujeeb 27 Dec 2026, Pro). The parent pays the school's
 * own UPI ID from a QR code or a UPI link with the amount filled in, then tells us the UPI
 * reference number and/or adds a screenshot. Nothing is recorded until the office has
 * checked its bank and confirms; then the payment, receipt and ledger entries are made as
 * for any payment taken at the office. No gateway, no charge, no convenience fee: UPI charges
 * can't be passed on to parents.
 */

const PARENT = { preHandler: requireRole(['parent']) };
const dueIds = z.array(z.uuid()).min(1).max(50);

async function upiSettings(tx: Tx, schoolId: string) {
  const [s] = await tx
    .select({ upiId: paymentSetting.upiId, payeeName: paymentSetting.upiPayeeName })
    .from(paymentSetting)
    .where(eq(paymentSetting.schoolId, schoolId));
  const [sc] = await tx.select({ name: school.name }).from(school).where(eq(school.id, schoolId));
  return { upiId: s?.upiId ?? null, payeeName: s?.payeeName || sc?.name || 'School' };
}

/** Can parents pay this school by UPI today? */
export async function upiAvailability(tx: Tx, schoolId: string) {
  const s = await upiSettings(tx, schoolId);
  if (!(await currentPlan(tx, schoolId, todayIst())).isPro) {
    return {
      ok: false as const,
      reason: 'Online payment is not available. Please pay at the school office.',
      s,
    };
  }
  if (!s.upiId)
    return { ok: false as const, reason: 'The school does not take fees by UPI yet.', s };
  return { ok: true as const, s };
}

/** The chosen dues, each paid in full. */
async function chosenDues(tx: Tx, studentId: string, ids: string[]) {
  const dues = await tx
    .select()
    .from(studentDue)
    .where(
      and(
        eq(studentDue.studentId, studentId),
        inArray(studentDue.id, ids),
        inArray(studentDue.status, ['open', 'part_paid']),
      ),
    );
  if (dues.length !== ids.length) {
    throw badRequest('Some of these fees are already paid. Please refresh.');
  }
  const allocations = dues.map((d) => ({
    studentDueId: d.id,
    amountPaise: d.amountPaise + d.lateFeePaise - d.paidPaise - d.concessionPaise,
  }));
  const amountPaise = allocations.reduce((t, x) => t + x.amountPaise, 0);
  if (amountPaise <= 0) throw badRequest('Nothing to pay.');
  return { allocations, amountPaise };
}

/** Has this reference already been used, in a claim or in a payment the office recorded? */
async function refUsed(tx: Tx, ref: string, exceptClaimId?: string) {
  const [c] = await tx
    .select({ id: upiPaymentClaim.id })
    .from(upiPaymentClaim)
    .where(
      and(
        eq(upiPaymentClaim.upiRef, ref),
        ne(upiPaymentClaim.status, 'rejected'),
        exceptClaimId ? ne(upiPaymentClaim.id, exceptClaimId) : undefined,
      ),
    )
    .limit(1);
  if (c) return true;
  const [p] = await tx
    .select({ id: payment.id })
    .from(payment)
    .where(and(eq(payment.reference, ref), eq(payment.status, 'completed')))
    .limit(1);
  return Boolean(p);
}

const usedRef = () =>
  new AppError(
    409,
    'reference_used',
    'This UPI reference number has already been used. Check the number in your UPI app.',
  );

export function registerUpiPayments(app: FastifyInstance) {
  /* ---- School setting (Admin) ---- */

  app.put('/payment-settings/upi', { preHandler: requireRole(['admin']) }, async (req) => {
    const input = z
      .object({
        upiId: z
          .string()
          .trim()
          .max(260)
          .refine((v) => v === '' || UPI_ID.test(v), 'That is not a UPI ID, e.g. school@okaxis'),
        payeeName: z.string().trim().max(50).optional(),
      })
      .parse(req.body);
    return inSchool(app, req, async (tx) => {
      const { schoolId } = authOf(req);
      const values = { upiId: input.upiId || null, upiPayeeName: input.payeeName || null };
      await tx
        .insert(paymentSetting)
        .values({ schoolId, ...values, ...stamp(req, 'create') })
        .onConflictDoUpdate({
          target: paymentSetting.schoolId,
          set: { ...values, ...stamp(req, 'update') },
        });
      await audit(tx, req, 'update', 'payment_setting', schoolId, values);
      return upiSettings(tx, schoolId);
    });
  });

  /* ---- Parents ---- */

  /** The QR code and UPI link for the chosen fees, with the exact amount. */
  app.post('/parent/children/:id/upi', PARENT, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = z.object({ dueIds }).parse(req.body);
    return inSchool(app, req, async (tx) => {
      const auth = authOf(req);
      await assertMine(tx, auth, id);
      const a = await upiAvailability(tx, auth.schoolId);
      if (!a.ok) throw new AppError(409, 'not_available', a.reason);
      const { amountPaise } = await chosenDues(tx, id, input.dueIds);
      const [st] = await tx
        .select({ admissionNo: student.admissionNo, firstName: student.firstName })
        .from(student)
        .where(eq(student.id, id));
      // The note helps the office match the bank entry to the child.
      const link = upiPayLink({
        upiId: a.s.upiId!,
        payeeName: a.s.payeeName,
        amountPaise,
        note: `Fees ${st!.admissionNo} ${st!.firstName}`,
      });
      return {
        amountPaise,
        upiId: a.s.upiId,
        payeeName: a.s.payeeName,
        link,
        qrPng: await QRCode.toDataURL(link, { margin: 1, width: 320, errorCorrectionLevel: 'M' }),
      };
    });
  });

  /** "I have paid": the reference number and/or a screenshot, for the office to check. */
  app.post('/parent/children/:id/upi-claims', PARENT, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const input = z
      .object({
        dueIds,
        upiRef: z
          .string()
          .transform(cleanUpiRef)
          .refine((v) => v === '' || UPI_REF.test(v), 'The UPI reference number has 12 digits.')
          .optional(),
        screenshotFileId: z.uuid().optional(),
      })
      .parse(req.body);
    const upiRef = input.upiRef || null;
    if (!upiRef && !input.screenshotFileId) {
      throw badRequest('Give the 12-digit UPI reference number or add a screenshot.');
    }
    return inSchool(app, req, async (tx) => {
      const auth = authOf(req);
      await assertMine(tx, auth, id);
      const a = await upiAvailability(tx, auth.schoolId);
      if (!a.ok) throw new AppError(409, 'not_available', a.reason);
      const { allocations, amountPaise } = await chosenDues(tx, id, input.dueIds);
      if (input.screenshotFileId) {
        await ownUpload(tx, auth, input.screenshotFileId, 'photo');
      }
      if (upiRef && (await refUsed(tx, upiRef))) throw usedRef();
      const [waiting] = await tx
        .select({ id: upiPaymentClaim.id })
        .from(upiPaymentClaim)
        .where(and(eq(upiPaymentClaim.studentId, id), eq(upiPaymentClaim.status, 'waiting')))
        .limit(1);
      if (waiting) {
        throw new AppError(
          409,
          'claim_waiting',
          'A UPI payment for this child is already waiting for the school to check.',
        );
      }
      const [c] = await tx
        .insert(upiPaymentClaim)
        .values({
          schoolId: auth.schoolId,
          studentId: id,
          userId: auth.userId,
          allocations,
          amountPaise,
          upiRef,
          screenshotFileId: input.screenshotFileId ?? null,
          ...stamp(req, 'create'),
        })
        .returning();
      await audit(tx, req, 'create', 'upi_payment_claim', c!.id, { amountPaise, upiRef });
      return reply.code(201).send({ id: c!.id, status: c!.status, amountPaise });
    });
  });

  /** A parent's UPI payments for a child and where they stand. */
  app.get('/parent/children/:id/upi-claims', PARENT, async (req) => {
    const { id } = idParam.parse(req.params);
    return inSchool(app, req, async (tx) => {
      await assertMine(tx, authOf(req), id);
      const rows = await tx
        .select({
          id: upiPaymentClaim.id,
          createdAt: upiPaymentClaim.createdAt,
          amountPaise: upiPaymentClaim.amountPaise,
          upiRef: upiPaymentClaim.upiRef,
          status: upiPaymentClaim.status,
          rejectReason: upiPaymentClaim.rejectReason,
          receiptId: receipt.id,
        })
        .from(upiPaymentClaim)
        .leftJoin(receipt, eq(receipt.paymentId, upiPaymentClaim.paymentId))
        .where(eq(upiPaymentClaim.studentId, id))
        .orderBy(desc(upiPaymentClaim.createdAt))
        .limit(20);
      return { claims: rows };
    });
  });

  /* ---- Office ---- */

  app.get('/upi-claims', { preHandler: OFFICE }, async (req) => {
    const q = z
      .object({ status: z.enum(['waiting', 'confirmed', 'rejected']).default('waiting') })
      .parse(req.query);
    return inSchool(app, req, async (tx) => {
      const rows = await tx
        .select({
          id: upiPaymentClaim.id,
          createdAt: upiPaymentClaim.createdAt,
          amountPaise: upiPaymentClaim.amountPaise,
          upiRef: upiPaymentClaim.upiRef,
          hasScreenshot: sql<boolean>`${upiPaymentClaim.screenshotFileId} is not null`,
          status: upiPaymentClaim.status,
          rejectReason: upiPaymentClaim.rejectReason,
          decidedAt: upiPaymentClaim.decidedAt,
          studentId: upiPaymentClaim.studentId,
          studentName: sql<string>`trim(${student.firstName} || ' ' || coalesce(${student.lastName}, ''))`,
          admissionNo: student.admissionNo,
          receiptId: receipt.id,
        })
        .from(upiPaymentClaim)
        .innerJoin(student, eq(student.id, upiPaymentClaim.studentId))
        .leftJoin(receipt, eq(receipt.paymentId, upiPaymentClaim.paymentId))
        .where(eq(upiPaymentClaim.status, q.status))
        .orderBy(
          q.status === 'waiting' ? upiPaymentClaim.createdAt : desc(upiPaymentClaim.decidedAt),
        )
        .limit(200);
      return { claims: rows };
    });
  });

  app.get('/upi-claims/:id/screenshot', { preHandler: OFFICE }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    return inSchool(app, req, async (tx) => {
      const [c] = await tx
        .select({ fileId: upiPaymentClaim.screenshotFileId })
        .from(upiPaymentClaim)
        .where(eq(upiPaymentClaim.id, id));
      if (!c?.fileId) throw notFound('Screenshot');
      return sendFile(app, tx, reply, c.fileId);
    });
  });

  /** The money is in the school's bank: record it and make the receipt. */
  app.post('/upi-claims/:id/confirm', { preHandler: OFFICE }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = z
      .object({
        /** The reference as it appears in the bank statement, if the parent gave none. */
        upiRef: z
          .string()
          .transform(cleanUpiRef)
          .refine((v) => v === '' || UPI_REF.test(v), 'The UPI reference number has 12 digits.')
          .optional(),
        paidOn: z.iso.date().optional(),
      })
      .parse(req.body ?? {});
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const [c] = await tx
        .select()
        .from(upiPaymentClaim)
        .where(eq(upiPaymentClaim.id, id))
        .for('update');
      if (!c) throw notFound('UPI payment');
      if (c.status !== 'waiting') throw badRequest('This payment has already been checked.');
      const ref = input.upiRef || c.upiRef;
      if (ref && (await refUsed(tx, ref, c.id))) throw usedRef();
      const base = {
        schoolId: c.schoolId,
        userId: auth.userId,
        studentId: c.studentId,
        amountPaise: c.amountPaise,
        mode: 'upi' as const,
        paidOn: input.paidOn ?? todayIst(),
        reference: ref,
        note: 'Paid by the parent to the school UPI ID; checked by the office.',
      };
      // If the dues changed meanwhile (say cash was taken), apply the money oldest first.
      let result: { paymentId: string } | null = null;
      let error = '';
      for (const allocations of [c.allocations, undefined]) {
        try {
          result = await tx.transaction((sp) => recordFeePayment(sp, { ...base, allocations }));
          break;
        } catch (e) {
          if (!(e instanceof AppError)) throw e;
          error = e.message;
        }
      }
      if (!result) {
        throw new AppError(409, 'cannot_apply', `This payment can't be recorded: ${error}`);
      }
      await tx
        .update(upiPaymentClaim)
        .set({
          status: 'confirmed',
          upiRef: ref,
          paymentId: result.paymentId,
          decidedBy: auth.userId,
          decidedAt: new Date(),
          ...stamp(req, 'update'),
        })
        .where(eq(upiPaymentClaim.id, id));
      await audit(tx, req, 'approve', 'upi_payment_claim', id, { paymentId: result.paymentId });
      const [r] = await tx.select().from(receipt).where(eq(receipt.paymentId, result.paymentId));
      return { status: 'confirmed', paymentId: result.paymentId, receiptId: r?.id ?? null };
    });
  });

  /** Not in the bank (or wrong amount): tell the parent why. */
  app.post('/upi-claims/:id/reject', { preHandler: OFFICE }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = z.object({ reason: z.string().trim().min(3).max(200) }).parse(req.body);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const [c] = await tx
        .select()
        .from(upiPaymentClaim)
        .where(eq(upiPaymentClaim.id, id))
        .for('update');
      if (!c) throw notFound('UPI payment');
      if (c.status !== 'waiting') throw badRequest('This payment has already been checked.');
      await tx
        .update(upiPaymentClaim)
        .set({
          status: 'rejected',
          rejectReason: input.reason,
          decidedBy: auth.userId,
          decidedAt: new Date(),
          ...stamp(req, 'update'),
        })
        .where(eq(upiPaymentClaim.id, id));
      await audit(tx, req, 'reject', 'upi_payment_claim', id, { reason: input.reason });
      const [st] = await tx
        .select({ firstName: student.firstName })
        .from(student)
        .where(eq(student.id, c.studentId));
      await tx.insert(message).values({
        schoolId: c.schoolId,
        userId: c.userId,
        studentId: c.studentId,
        purpose: 'alert',
        title: `UPI payment for ${st?.firstName ?? 'your child'} not confirmed`,
        body: `The school could not confirm your UPI payment: ${input.reason}. Please contact the school office.`,
        link: `/children/${c.studentId}/fees`,
      });
      return { status: 'rejected' };
    });
  });
}
