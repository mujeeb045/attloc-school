import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  and,
  asc,
  enrolment,
  eq,
  gte,
  inArray,
  lte,
  payment,
  receipt,
  schoolClass,
  section,
  sql,
  student,
  studentDue,
} from '@attloc/db';
import { inSchool } from '../../context.js';
import { badRequest } from '../../errors.js';
import { isoDate } from '../setup/common.js';
import { OFFICE } from './structures.js';
import { todayIst } from './util.js';

/*
 * Fee reports (FR-FEE-09): collection for a date range (by day and by mode, every receipt
 * listed) and dues (outstanding by class, defaulters with overdue amounts). Cancelled
 * receipts are listed but not counted. Convenience fees never appear here (CHG-19).
 */

const rangeQuery = z.object({ from: isoDate, to: isoDate });
const duesQuery = z.object({
  classId: z.uuid().optional(),
  sectionId: z.uuid().optional(),
  overdueOnly: z.enum(['true', 'false']).default('false'),
});

export function registerReports(app: FastifyInstance) {
  app.get('/fee-reports/collection', { preHandler: OFFICE }, async (req) => {
    const { from, to } = rangeQuery.parse(req.query);
    if (from > to) throw badRequest('The start date is after the end date.');
    return inSchool(app, req, async (tx) => {
      const rows = await tx
        .select({
          paymentId: payment.id,
          paidOn: payment.paidOn,
          mode: payment.mode,
          amountPaise: payment.amountPaise,
          reference: payment.reference,
          status: payment.status,
          receiptId: receipt.id,
          receiptNo: receipt.displayNo,
          studentId: student.id,
          studentName: sql<string>`trim(${student.firstName} || ' ' || coalesce(${student.lastName}, ''))`,
          admissionNo: student.admissionNo,
        })
        .from(payment)
        .innerJoin(student, eq(student.id, payment.studentId))
        .leftJoin(receipt, eq(receipt.paymentId, payment.id))
        .where(and(gte(payment.paidOn, from), lte(payment.paidOn, to)))
        .orderBy(asc(payment.paidOn), asc(receipt.receiptNo));
      const counted = rows.filter((r) => r.status === 'completed');
      const byMode: Record<string, number> = {};
      const byDay: Record<string, number> = {};
      for (const r of counted) {
        byMode[r.mode] = (byMode[r.mode] ?? 0) + r.amountPaise;
        byDay[r.paidOn] = (byDay[r.paidOn] ?? 0) + r.amountPaise;
      }
      return {
        from,
        to,
        totalPaise: counted.reduce((s, r) => s + r.amountPaise, 0),
        receipts: counted.length,
        cancelled: rows.length - counted.length,
        byMode,
        byDay: Object.entries(byDay).map(([day, amountPaise]) => ({ day, amountPaise })),
        rows,
      };
    });
  });

  /** Students who owe money, with what is overdue today, plus totals by class. */
  app.get('/fee-reports/dues', { preHandler: OFFICE }, async (req) => {
    const q = duesQuery.parse(req.query);
    const today = todayIst();
    return inSchool(app, req, async (tx) => {
      const out = sql<string>`sum(${studentDue.amountPaise} + ${studentDue.lateFeePaise} - ${studentDue.paidPaise} - ${studentDue.concessionPaise})`;
      const overdue = sql<string>`coalesce(sum(${studentDue.amountPaise} + ${studentDue.lateFeePaise} - ${studentDue.paidPaise} - ${studentDue.concessionPaise}) filter (where ${studentDue.dueOn} < ${today}::date), 0)`;
      const rows = await tx
        .select({
          studentId: student.id,
          studentName: sql<string>`trim(${student.firstName} || ' ' || coalesce(${student.lastName}, ''))`,
          admissionNo: student.admissionNo,
          classId: enrolment.classId,
          className: schoolClass.name,
          sectionName: section.name,
          classOrder: schoolClass.sortOrder,
          outstandingPaise: out,
          overduePaise: overdue,
          oldestDueOn: sql<string>`min(${studentDue.dueOn})`,
        })
        .from(studentDue)
        .innerJoin(student, eq(student.id, studentDue.studentId))
        .innerJoin(
          enrolment,
          and(
            eq(enrolment.studentId, student.id),
            inArray(enrolment.status, ['active', 'joining']),
          ),
        )
        .innerJoin(schoolClass, eq(schoolClass.id, enrolment.classId))
        .leftJoin(section, eq(section.id, enrolment.sectionId))
        .where(
          and(
            inArray(studentDue.status, ['open', 'part_paid']),
            q.classId ? eq(enrolment.classId, q.classId) : undefined,
            q.sectionId ? eq(enrolment.sectionId, q.sectionId) : undefined,
          ),
        )
        .groupBy(
          student.id,
          enrolment.classId,
          schoolClass.name,
          schoolClass.sortOrder,
          section.name,
        )
        .orderBy(asc(schoolClass.sortOrder), asc(section.name), asc(student.firstName));
      const students = rows
        .map((r) => ({
          ...r,
          outstandingPaise: Number(r.outstandingPaise),
          overduePaise: Number(r.overduePaise),
        }))
        .filter((r) => r.outstandingPaise > 0 && (q.overdueOnly === 'false' || r.overduePaise > 0));
      const byClass = new Map<
        string,
        { className: string; students: number; outstandingPaise: number; overduePaise: number }
      >();
      for (const s of students) {
        const c = byClass.get(s.classId) ?? {
          className: s.className,
          students: 0,
          outstandingPaise: 0,
          overduePaise: 0,
        };
        c.students += 1;
        c.outstandingPaise += s.outstandingPaise;
        c.overduePaise += s.overduePaise;
        byClass.set(s.classId, c);
      }
      return {
        asOf: today,
        totalOutstandingPaise: students.reduce((s, r) => s + r.outstandingPaise, 0),
        totalOverduePaise: students.reduce((s, r) => s + r.overduePaise, 0),
        byClass: [...byClass.entries()].map(([classId, c]) => ({ classId, ...c })),
        students: students.map(({ classOrder: _o, ...r }) => r),
      };
    });
  });
}
