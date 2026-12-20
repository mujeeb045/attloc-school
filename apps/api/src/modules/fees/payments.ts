import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  academicYear,
  and,
  asc,
  cancelUnpaidDues,
  concession,
  createDuesForStudent,
  desc,
  feeHead,
  feeStructureItem,
  gt,
  dueStatusFor,
  enrolment,
  eq,
  guardian,
  inArray,
  ledgerEntry,
  payment,
  paymentAllocation,
  postLedger,
  receipt,
  receiptCounter,
  refund,
  school,
  schoolClass,
  section,
  sql,
  student,
  studentDue,
  studentFeeOption,
  studentGuardian,
  type Tx,
  queuePaymentConfirmation,
} from '@attloc/db';
import { formatRupees } from '@attloc/shared';
import { authOf } from '../../auth.js';
import { audit, inSchool, stamp } from '../../context.js';
import { AppError, badRequest, notFound } from '../../errors.js';
import { idParam, isoDate } from '../setup/common.js';
import { OFFICE } from './structures.js';
import { todayIst } from './util.js';

/*
 * Collecting fees (FR-FEE-04 concessions, 05 payments, 06 ledger, 07 receipts, 08 cancel).
 * Every money change locks the student's dues, writes its ledger entry and updates the due
 * totals in one transaction. Receipt numbers come from a per-year counter row that is
 * incremented in the same transaction, so they never skip or repeat.
 */

const amount = z.number().int().min(1).max(100_000_000_00);

const paymentInput = z
  .object({
    studentId: z.uuid(),
    amountPaise: amount,
    mode: z.enum(['cash', 'cheque', 'upi', 'bank_transfer']),
    paidOn: isoDate.optional(),
    reference: z.string().trim().max(60).optional(),
    note: z.string().trim().max(200).optional(),
    /** Leave out to fill the oldest dues first. */
    allocations: z
      .array(z.object({ studentDueId: z.uuid(), amountPaise: amount }))
      .max(100)
      .optional(),
  })
  .refine((p) => p.mode === 'cash' || !!p.reference, {
    message: 'Enter the cheque number or transaction reference.',
    path: ['reference'],
  });

const cancelInput = z.object({ reason: z.string().trim().min(3).max(200) });

const concessionInput = z.object({
  studentDueId: z.uuid(),
  kind: z.enum(['amount', 'percent']),
  value: z.number().int().min(1),
  reason: z.string().trim().min(3).max(200),
});

type Due = typeof studentDue.$inferSelect;
const outstanding = (d: Due) => d.amountPaise + d.lateFeePaise - d.paidPaise - d.concessionPaise;

async function lockDues(tx: Tx, studentId: string): Promise<Due[]> {
  return tx
    .select()
    .from(studentDue)
    .where(
      and(eq(studentDue.studentId, studentId), inArray(studentDue.status, ['open', 'part_paid'])),
    )
    .orderBy(asc(studentDue.dueOn), asc(studentDue.createdAt))
    .for('update');
}

async function currentYear(tx: Tx) {
  const [y] = await tx.select().from(academicYear).where(eq(academicYear.isCurrent, true));
  if (!y) throw badRequest('Set up the current academic year first.');
  return y;
}

async function nextReceiptNo(tx: Tx, schoolId: string, yearId: string): Promise<number> {
  const [row] = await tx
    .insert(receiptCounter)
    .values({ schoolId, academicYearId: yearId, lastNo: 1 })
    .onConflictDoUpdate({
      target: [receiptCounter.schoolId, receiptCounter.academicYearId],
      set: { lastNo: sql`${receiptCounter.lastNo} + 1`, updatedAt: new Date() },
    })
    .returning({ lastNo: receiptCounter.lastNo });
  return row!.lastNo;
}

async function setDue(tx: Tx, d: Due, changes: { paidPaise?: number; concessionPaise?: number }) {
  const next = { ...d, ...changes };
  await tx
    .update(studentDue)
    .set({ ...changes, status: dueStatusFor(next), updatedAt: new Date() })
    .where(eq(studentDue.id, d.id));
}

/** Everything the fees tab of a student profile shows. */
export async function studentFees(tx: Tx, studentId: string) {
  const [kid] = await tx.select({ id: student.id }).from(student).where(eq(student.id, studentId));
  if (!kid) throw notFound('Student');
  const dues = await tx
    .select({
      id: studentDue.id,
      label: studentDue.label,
      dueOn: studentDue.dueOn,
      amountPaise: studentDue.amountPaise,
      lateFeePaise: studentDue.lateFeePaise,
      lateFeeWaived: studentDue.lateFeeWaived,
      paidPaise: studentDue.paidPaise,
      concessionPaise: studentDue.concessionPaise,
      status: studentDue.status,
      yearLabel: academicYear.label,
    })
    .from(studentDue)
    .innerJoin(academicYear, eq(academicYear.id, studentDue.academicYearId))
    .where(and(eq(studentDue.studentId, studentId), sql`${studentDue.status} <> 'cancelled'`))
    .orderBy(asc(studentDue.dueOn), asc(studentDue.createdAt));
  const entries = await tx
    .select()
    .from(ledgerEntry)
    .where(eq(ledgerEntry.studentId, studentId))
    .orderBy(asc(ledgerEntry.postedAt), asc(ledgerEntry.id));
  let balance = 0;
  const ledger = entries.map((e) => {
    balance += e.debitPaise - e.creditPaise;
    return {
      id: e.id,
      postedOn: e.postedOn,
      entryType: e.entryType,
      narration: e.narration,
      debitPaise: e.debitPaise,
      creditPaise: e.creditPaise,
      balancePaise: balance,
    };
  });
  const payments = await tx
    .select({
      id: payment.id,
      paidOn: payment.paidOn,
      mode: payment.mode,
      amountPaise: payment.amountPaise,
      reference: payment.reference,
      status: payment.status,
      cancelReason: payment.cancelReason,
      receiptId: receipt.id,
      receiptNo: receipt.displayNo,
    })
    .from(payment)
    .leftJoin(receipt, eq(receipt.paymentId, payment.id))
    .where(eq(payment.studentId, studentId))
    .orderBy(desc(payment.createdAt));
  const concessions = await tx
    .select({
      id: concession.id,
      studentDueId: concession.studentDueId,
      dueLabel: studentDue.label,
      amountPaise: concession.amountPaise,
      reason: concession.reason,
      status: concession.status,
    })
    .from(concession)
    .innerJoin(studentDue, eq(studentDue.id, concession.studentDueId))
    .where(eq(concession.studentId, studentId))
    .orderBy(desc(concession.createdAt));
  const options = await tx
    .select({
      id: studentFeeOption.id,
      feeHeadId: studentFeeOption.feeHeadId,
      headName: feeHead.name,
      fromDate: studentFeeOption.fromDate,
      toDate: studentFeeOption.toDate,
      yearLabel: academicYear.label,
    })
    .from(studentFeeOption)
    .innerJoin(feeHead, eq(feeHead.id, studentFeeOption.feeHeadId))
    .innerJoin(academicYear, eq(academicYear.id, studentFeeOption.academicYearId))
    .where(eq(studentFeeOption.studentId, studentId))
    .orderBy(asc(studentFeeOption.fromDate));
  const today = todayIst();
  const open = dues.filter((d) => d.status === 'open' || d.status === 'part_paid');
  return {
    balancePaise: balance,
    overduePaise: open
      .filter((d) => d.dueOn < today)
      .reduce((s, d) => s + d.amountPaise + d.lateFeePaise - d.paidPaise - d.concessionPaise, 0),
    dues: dues.map((d) => ({
      ...d,
      outstandingPaise: d.amountPaise + d.lateFeePaise - d.paidPaise - d.concessionPaise,
    })),
    ledger,
    payments,
    concessions,
    options,
  };
}

/** What a printed receipt shows (FR-FEE-07). */
export async function receiptView(tx: Tx, receiptId: string) {
  const [r] = await tx
    .select({
      id: receipt.id,
      displayNo: receipt.displayNo,
      status: receipt.status,
      paymentId: receipt.paymentId,
      schoolName: school.name,
      schoolAddress: school.address,
      schoolCity: school.city,
      schoolPhone: school.phone,
      gstin: school.gstin,
      paidOn: payment.paidOn,
      mode: payment.mode,
      amountPaise: payment.amountPaise,
      reference: payment.reference,
      cancelReason: payment.cancelReason,
      cancelledAt: payment.cancelledAt,
      studentId: student.id,
      studentName: sql<string>`trim(${student.firstName} || ' ' || coalesce(${student.lastName}, ''))`,
      admissionNo: student.admissionNo,
      yearLabel: academicYear.label,
    })
    .from(receipt)
    .innerJoin(payment, eq(payment.id, receipt.paymentId))
    .innerJoin(student, eq(student.id, payment.studentId))
    .innerJoin(school, eq(school.id, receipt.schoolId))
    .innerJoin(academicYear, eq(academicYear.id, receipt.academicYearId))
    .where(eq(receipt.id, receiptId));
  if (!r) throw notFound('Receipt');
  const [place] = await tx
    .select({ className: schoolClass.name, sectionName: section.name })
    .from(enrolment)
    .innerJoin(schoolClass, eq(schoolClass.id, enrolment.classId))
    .leftJoin(section, eq(section.id, enrolment.sectionId))
    .where(
      and(eq(enrolment.studentId, r.studentId), inArray(enrolment.status, ['active', 'joining'])),
    )
    .limit(1);
  const [payer] = await tx
    .select({ name: guardian.name })
    .from(studentGuardian)
    .innerJoin(guardian, eq(guardian.id, studentGuardian.guardianId))
    .where(and(eq(studentGuardian.studentId, r.studentId), eq(studentGuardian.isPrimary, true)))
    .limit(1);
  const lines = await tx
    .select({ label: studentDue.label, amountPaise: paymentAllocation.amountPaise })
    .from(paymentAllocation)
    .innerJoin(studentDue, eq(studentDue.id, paymentAllocation.studentDueId))
    .where(eq(paymentAllocation.paymentId, r.paymentId))
    .orderBy(asc(studentDue.dueOn));
  return {
    ...r,
    className: place?.className ?? null,
    sectionName: place?.sectionName ?? null,
    receivedFrom: payer?.name ?? null,
    lines,
    refunds: await tx
      .select({
        id: refund.id,
        amountPaise: refund.amountPaise,
        mode: refund.mode,
        reason: refund.reason,
        refundedOn: refund.refundedOn,
      })
      .from(refund)
      .where(eq(refund.paymentId, r.paymentId))
      .orderBy(asc(refund.refundedOn)),
  };
}

/**
 * Record a fee payment: split it over the dues (oldest first unless given), issue the
 * receipt, post the ledger and queue the parents' confirmation. Used by the office and by
 * confirmed online payments. The caller holds the school's transaction and audits it.
 */
export async function recordFeePayment(
  tx: Tx,
  input: {
    schoolId: string;
    userId: string;
    studentId: string;
    amountPaise: number;
    mode: 'cash' | 'cheque' | 'upi' | 'bank_transfer' | 'online';
    paidOn: string;
    reference?: string | null;
    note?: string | null;
    allocations?: { studentDueId: string; amountPaise: number }[];
    convenienceFeePaise?: number;
    paymentOrderId?: string | null;
  },
) {
  const { schoolId, userId, paidOn } = input;
  const year = await currentYear(tx);
  const dues = await lockDues(tx, input.studentId);
  const total = dues.reduce((s, d) => s + outstanding(d), 0);
  if (total === 0) throw badRequest('This student has nothing to pay.');

  // Decide how the money is split across dues.
  let split: { due: Due; amountPaise: number }[];
  if (input.allocations?.length) {
    split = input.allocations.map((a) => {
      const due = dues.find((d) => d.id === a.studentDueId);
      if (!due) throw badRequest('A chosen due is already paid or not this student’s.');
      if (a.amountPaise > outstanding(due)) {
        throw badRequest(`${due.label}: only ${formatRupees(outstanding(due))} is left to pay.`);
      }
      return { due, amountPaise: a.amountPaise };
    });
    const sum = split.reduce((s, a) => s + a.amountPaise, 0);
    if (sum !== input.amountPaise) {
      throw badRequest('The amounts for each due must add up to the amount received.');
    }
  } else {
    if (input.amountPaise > total) {
      throw badRequest(`That is more than the ${formatRupees(total)} this student owes.`);
    }
    let left = input.amountPaise;
    split = [];
    for (const due of dues) {
      if (left === 0) break;
      const take = Math.min(left, outstanding(due));
      if (take > 0) split.push({ due, amountPaise: take });
      left -= take;
    }
  }
  const who = { createdBy: userId, updatedBy: userId };
  const [pay] = await tx
    .insert(payment)
    .values({
      schoolId,
      studentId: input.studentId,
      mode: input.mode,
      amountPaise: input.amountPaise,
      convenienceFeePaise: input.convenienceFeePaise ?? 0,
      paidOn,
      reference: input.reference ?? null,
      note: input.note ?? null,
      paymentOrderId: input.paymentOrderId ?? null,
      ...who,
    })
    .returning();
  for (const a of split) {
    await tx.insert(paymentAllocation).values({
      schoolId,
      paymentId: pay!.id,
      studentDueId: a.due.id,
      amountPaise: a.amountPaise,
      ...who,
    });
    await setDue(tx, a.due, { paidPaise: a.due.paidPaise + a.amountPaise });
  }
  const no = await nextReceiptNo(tx, schoolId, year.id);
  const [rec] = await tx
    .insert(receipt)
    .values({
      schoolId,
      academicYearId: year.id,
      receiptNo: no,
      displayNo: `${year.label}/${String(no).padStart(6, '0')}`,
      paymentId: pay!.id,
      ...who,
    })
    .returning();
  await postLedger(tx, {
    schoolId,
    studentId: input.studentId,
    academicYearId: year.id,
    entryType: 'payment',
    creditPaise: input.amountPaise,
    sourceTable: 'payment',
    sourceId: pay!.id,
    narration: `Payment, ${input.mode.replace('_', ' ')}, receipt ${rec!.displayNo}`,
    postedOn: paidOn,
    postedBy: userId,
  });
  await queuePaymentConfirmation(tx, schoolId, pay!.id, rec!.displayNo, rec!.id);
  return { paymentId: pay!.id, receiptId: rec!.id, receiptNo: rec!.displayNo };
}

export function registerPayments(app: FastifyInstance) {
  app.get('/students/:id/fees', { preHandler: OFFICE }, async (req) => {
    const { id } = idParam.parse(req.params);
    return inSchool(app, req, (tx) => studentFees(tx, id));
  });

  app.post('/payments', { preHandler: OFFICE }, async (req, reply) => {
    const input = paymentInput.parse(req.body);
    const result = await inSchool(app, req, async (tx) => {
      const { schoolId, userId } = authOf(req);
      const today = todayIst();
      const paidOn = input.paidOn ?? today;
      if (paidOn > today) throw badRequest('The payment date cannot be in the future.');
      const r = await recordFeePayment(tx, { ...input, schoolId, userId, paidOn });
      await audit(tx, req, 'create', 'payment', r.paymentId, {
        amountPaise: input.amountPaise,
        mode: input.mode,
        receipt: r.receiptNo,
      });
      return r;
    });
    return reply.code(201).send(result);
  });

  /** Cancel a receipt (FR-FEE-08, AC-S7): it stays visible as Cancelled; the ledger reverses. */
  app.post('/payments/:id/cancel', { preHandler: OFFICE }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { reason } = cancelInput.parse(req.body);
    return inSchool(app, req, async (tx) => {
      const { userId } = authOf(req);
      const [pay] = await tx.select().from(payment).where(eq(payment.id, id)).for('update');
      if (!pay) throw notFound('Payment');
      if (pay.status === 'cancelled') throw badRequest('This receipt is already cancelled.');
      if (pay.mode === 'online') {
        throw new AppError(409, 'online', 'Online payments are refunded, not cancelled.');
      }
      const allocations = await tx
        .select()
        .from(paymentAllocation)
        .where(eq(paymentAllocation.paymentId, id));
      const dues = await tx
        .select()
        .from(studentDue)
        .where(
          inArray(
            studentDue.id,
            allocations.map((a) => a.studentDueId),
          ),
        )
        .for('update');
      for (const a of allocations) {
        const due = dues.find((d) => d.id === a.studentDueId)!;
        await setDue(tx, due, { paidPaise: due.paidPaise - a.amountPaise });
        due.paidPaise -= a.amountPaise;
      }
      await tx
        .update(payment)
        .set({
          status: 'cancelled',
          cancelReason: reason,
          cancelledBy: userId,
          cancelledAt: new Date(),
          ...stamp(req, 'update'),
        })
        .where(eq(payment.id, id));
      const [rec] = await tx
        .update(receipt)
        .set({ status: 'cancelled', ...stamp(req, 'update') })
        .where(eq(receipt.paymentId, id))
        .returning();
      const [original] = await tx
        .select({ id: ledgerEntry.id, academicYearId: ledgerEntry.academicYearId })
        .from(ledgerEntry)
        .where(and(eq(ledgerEntry.sourceTable, 'payment'), eq(ledgerEntry.sourceId, id)));
      await postLedger(tx, {
        schoolId: pay.schoolId,
        studentId: pay.studentId,
        academicYearId: original?.academicYearId ?? rec!.academicYearId,
        entryType: 'payment_cancel',
        debitPaise: pay.amountPaise,
        sourceTable: 'payment',
        sourceId: id,
        reversesEntryId: original?.id ?? null,
        narration: `Receipt ${rec?.displayNo ?? ''} cancelled: ${reason}`,
        postedOn: todayIst(),
        postedBy: userId,
      });
      await audit(tx, req, 'cancel', 'payment', id, { reason, receipt: rec?.displayNo });
      return studentFees(tx, pay.studentId);
    });
  });

  /**
   * Refund part or all of a payment (FR-FEE-12), for example when a child leaves mid-term.
   * The receipt stays as it is; the refund is recorded against it, the ledger gets a debit,
   * and the dues the payment had paid open up again, the latest due first. Money returned
   * through the payment gateway is returned there; this records it in the school's books.
   */
  app.post('/payments/:id/refund', { preHandler: OFFICE }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const input = z
      .object({
        amountPaise: z.number().int().positive(),
        mode: z.enum(['cash', 'cheque', 'upi', 'bank_transfer', 'online']),
        reason: z.string().trim().min(3).max(200),
        refundedOn: isoDate.optional(),
      })
      .parse(req.body);
    const out = await inSchool(app, req, async (tx) => {
      const { schoolId, userId } = authOf(req);
      const refundedOn = input.refundedOn ?? todayIst();
      if (refundedOn > todayIst()) throw badRequest('The refund date cannot be in the future.');
      const [pay] = await tx.select().from(payment).where(eq(payment.id, id)).for('update');
      if (!pay) throw notFound('Payment');
      if (pay.status === 'cancelled') throw badRequest('This receipt is cancelled.');
      if (refundedOn < pay.paidOn) throw badRequest('The refund cannot be before the payment.');
      const [done] = await tx
        .select({ total: sql<number>`coalesce(sum(${refund.amountPaise}), 0)::int` })
        .from(refund)
        .where(eq(refund.paymentId, id));
      const left = pay.amountPaise - (done?.total ?? 0);
      if (input.amountPaise > left) {
        throw badRequest(`At most ${formatRupees(left)} of this payment can still be refunded.`);
      }
      const [row] = await tx
        .insert(refund)
        .values({
          schoolId,
          paymentId: id,
          amountPaise: input.amountPaise,
          mode: input.mode,
          reason: input.reason,
          refundedOn,
          ...stamp(req, 'create'),
        })
        .returning();
      // Open up the dues this payment paid, latest due first.
      const allocated = await tx
        .select({ dueId: paymentAllocation.studentDueId, amount: paymentAllocation.amountPaise })
        .from(paymentAllocation)
        .innerJoin(studentDue, eq(studentDue.id, paymentAllocation.studentDueId))
        .where(eq(paymentAllocation.paymentId, id))
        .orderBy(desc(studentDue.dueOn));
      let toOpen = input.amountPaise;
      for (const a of allocated) {
        if (toOpen <= 0) break;
        const [due] = await tx
          .select()
          .from(studentDue)
          .where(eq(studentDue.id, a.dueId))
          .for('update');
        const take = Math.min(toOpen, a.amount, due!.paidPaise);
        if (take <= 0) continue;
        await setDue(tx, due!, { paidPaise: due!.paidPaise - take });
        toOpen -= take;
      }
      const [rec] = await tx.select().from(receipt).where(eq(receipt.paymentId, id));
      const [original] = await tx
        .select({ academicYearId: ledgerEntry.academicYearId })
        .from(ledgerEntry)
        .where(and(eq(ledgerEntry.sourceTable, 'payment'), eq(ledgerEntry.sourceId, id)));
      await postLedger(tx, {
        schoolId,
        studentId: pay.studentId,
        academicYearId: original?.academicYearId ?? rec!.academicYearId,
        entryType: 'refund',
        debitPaise: input.amountPaise,
        sourceTable: 'refund',
        sourceId: row!.id,
        narration: `Refund against receipt ${rec?.displayNo ?? ''}: ${input.reason}`,
        postedOn: refundedOn,
        postedBy: userId,
      });
      await audit(tx, req, 'create', 'refund', row!.id, {
        amountPaise: input.amountPaise,
        mode: input.mode,
        receipt: rec?.displayNo,
      });
      return { refund: row, fees: await studentFees(tx, pay.studentId) };
    });
    return reply.code(201).send(out);
  });

  app.get('/receipts/:id', { preHandler: OFFICE }, async (req) => {
    const { id } = idParam.parse(req.params);
    return inSchool(app, req, (tx) => receiptView(tx, id));
  });

  /** Concession on one due (FR-FEE-04): an amount or a percent of the due, with a reason. */
  app.post('/concessions', { preHandler: OFFICE }, async (req, reply) => {
    const input = concessionInput.parse(req.body);
    const out = await inSchool(app, req, async (tx) => {
      const { schoolId, userId } = authOf(req);
      const [due] = await tx
        .select()
        .from(studentDue)
        .where(eq(studentDue.id, input.studentDueId))
        .for('update');
      if (!due) throw notFound('Due');
      if (due.status === 'cancelled' || due.status === 'waived' || due.status === 'paid') {
        throw badRequest('This due has nothing left to reduce.');
      }
      if (input.kind === 'percent' && input.value > 100) {
        throw badRequest('A percent concession can be at most 100.');
      }
      const value =
        input.kind === 'percent' ? Math.floor((due.amountPaise * input.value) / 100) : input.value;
      const left = outstanding(due);
      if (value > left) {
        throw badRequest(`Only ${formatRupees(left)} is left on this due.`);
      }
      const [row] = await tx
        .insert(concession)
        .values({
          schoolId,
          studentId: due.studentId,
          studentDueId: due.id,
          kind: input.kind,
          value: input.value,
          amountPaise: value,
          reason: input.reason,
          approvedBy: userId,
          ...stamp(req, 'create'),
        })
        .returning();
      await setDue(tx, due, { concessionPaise: due.concessionPaise + value });
      await postLedger(tx, {
        schoolId,
        studentId: due.studentId,
        academicYearId: due.academicYearId,
        entryType: 'concession',
        creditPaise: value,
        sourceTable: 'concession',
        sourceId: row!.id,
        narration: `Concession on ${due.label}: ${input.reason}`,
        postedOn: todayIst(),
        postedBy: userId,
      });
      await audit(tx, req, 'create', 'concession', row!.id, { ...input, amountPaise: value });
      return studentFees(tx, due.studentId);
    });
    return reply.code(201).send(out);
  });

  /** Start an optional fee such as transport for a student (FR-FEE-02, applies_to opted_in). */
  app.post('/students/:id/fee-options', { preHandler: OFFICE }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const input = z.object({ feeHeadId: z.uuid(), fromDate: isoDate }).parse(req.body);
    const out = await inSchool(app, req, async (tx) => {
      const { schoolId, userId } = authOf(req);
      const [place] = await tx
        .select()
        .from(enrolment)
        .innerJoin(academicYear, eq(academicYear.id, enrolment.academicYearId))
        .where(and(eq(enrolment.studentId, id), inArray(enrolment.status, ['active', 'joining'])))
        .orderBy(desc(academicYear.startsOn))
        .limit(1);
      if (!place) throw badRequest('This student is not in a class this year.');
      const year = place.academic_year;
      if (input.fromDate > year.endsOn) throw badRequest(`Choose a date in ${year.label}.`);
      const [open] = await tx
        .select({ id: studentFeeOption.id })
        .from(studentFeeOption)
        .where(
          and(
            eq(studentFeeOption.studentId, id),
            eq(studentFeeOption.feeHeadId, input.feeHeadId),
            eq(studentFeeOption.academicYearId, year.id),
            sql`${studentFeeOption.toDate} is null`,
          ),
        );
      if (open) throw badRequest('This fee is already on for the student.');
      const [row] = await tx
        .insert(studentFeeOption)
        .values({
          schoolId,
          studentId: id,
          academicYearId: year.id,
          feeHeadId: input.feeHeadId,
          fromDate: input.fromDate < year.startsOn ? year.startsOn : input.fromDate,
          ...stamp(req, 'create'),
        })
        .returning();
      const made = await createDuesForStudent(tx, {
        schoolId,
        studentId: id,
        academicYearId: year.id,
        classId: place.enrolment.classId,
        joining: place.enrolment.status === 'joining',
        actorUserId: userId,
        today: todayIst(),
      });
      await audit(tx, req, 'create', 'student_fee_option', row!.id, {
        ...input,
        dues: made.length,
      });
      return studentFees(tx, id);
    });
    return reply.code(201).send(out);
  });

  /** Stop an optional fee: unpaid instalments due after the stop date are cancelled. */
  app.post('/fee-options/:id/stop', { preHandler: OFFICE }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { toDate } = z.object({ toDate: isoDate }).parse(req.body);
    return inSchool(app, req, async (tx) => {
      const [o] = await tx.select().from(studentFeeOption).where(eq(studentFeeOption.id, id));
      if (!o) throw notFound('Optional fee');
      if (toDate < o.fromDate) throw badRequest('The stop date is before it started.');
      await tx
        .update(studentFeeOption)
        .set({ toDate, ...stamp(req, 'update') })
        .where(eq(studentFeeOption.id, id));
      const later = await tx
        .select({ id: studentDue.id })
        .from(studentDue)
        .innerJoin(feeStructureItem, eq(feeStructureItem.id, studentDue.feeStructureItemId))
        .where(
          and(
            eq(studentDue.studentId, o.studentId),
            eq(studentDue.feeHeadId, o.feeHeadId),
            eq(studentDue.academicYearId, o.academicYearId),
            eq(feeStructureItem.appliesTo, 'opted_in'),
            gt(studentDue.dueOn, toDate),
          ),
        );
      const { cancelled, blocked } = await cancelUnpaidDues(
        tx,
        later.map((d) => d.id),
        'optional fee stopped',
        authOf(req).userId,
        todayIst(),
      );
      await audit(tx, req, 'update', 'student_fee_option', id, { toDate, cancelled, blocked });
      return studentFees(tx, o.studentId);
    });
  });

  /** Waive a due's late fee with a reason; it is not charged again on that due. */
  app.post('/dues/:id/waive-late-fee', { preHandler: OFFICE }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { reason } = cancelInput.parse(req.body);
    return inSchool(app, req, async (tx) => {
      const [due] = await tx.select().from(studentDue).where(eq(studentDue.id, id)).for('update');
      if (!due) throw notFound('Due');
      // Only the unpaid part of the late fee can be taken off.
      const waive = Math.min(due.lateFeePaise, outstanding(due));
      await tx
        .update(studentDue)
        .set({
          lateFeePaise: due.lateFeePaise - waive,
          lateFeeWaived: true,
          status: dueStatusFor({ ...due, lateFeePaise: due.lateFeePaise - waive }),
          ...stamp(req, 'update'),
        })
        .where(eq(studentDue.id, id));
      if (waive > 0) {
        await postLedger(tx, {
          schoolId: due.schoolId,
          studentId: due.studentId,
          academicYearId: due.academicYearId,
          entryType: 'late_fee_waiver',
          creditPaise: waive,
          sourceTable: 'student_due',
          sourceId: id,
          narration: `Late fee waived on ${due.label}: ${reason}`,
          postedOn: todayIst(),
          postedBy: authOf(req).userId,
        });
      }
      await audit(tx, req, 'update', 'student_due', id, { lateFeeWaived: waive, reason });
      return studentFees(tx, due.studentId);
    });
  });

  /** Undo a concession that was given by mistake, only while the due is still unpaid. */
  app.post('/concessions/:id/cancel', { preHandler: OFFICE }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { reason } = cancelInput.parse(req.body);
    return inSchool(app, req, async (tx) => {
      const [c] = await tx.select().from(concession).where(eq(concession.id, id)).for('update');
      if (!c) throw notFound('Concession');
      if (c.status !== 'active') throw badRequest('This concession is already cancelled.');
      const [due] = await tx
        .select()
        .from(studentDue)
        .where(eq(studentDue.id, c.studentDueId))
        .for('update');
      await tx
        .update(concession)
        .set({ status: 'cancelled', ...stamp(req, 'update') })
        .where(eq(concession.id, id));
      await setDue(tx, due!, { concessionPaise: due!.concessionPaise - c.amountPaise });
      await postLedger(tx, {
        schoolId: c.schoolId,
        studentId: c.studentId,
        academicYearId: due!.academicYearId,
        entryType: 'concession_cancel',
        debitPaise: c.amountPaise,
        sourceTable: 'concession',
        sourceId: id,
        narration: `Concession on ${due!.label} cancelled: ${reason}`,
        postedOn: todayIst(),
        postedBy: authOf(req).userId,
      });
      await audit(tx, req, 'cancel', 'concession', id, { reason });
      return studentFees(tx, c.studentId);
    });
  });
}
