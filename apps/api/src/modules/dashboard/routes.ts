import type { FastifyInstance } from 'fastify';
import {
  academicYear,
  and,
  attendanceDay,
  checkinDevice,
  concern,
  countedStudents,
  currentPlan,
  enquiry,
  eq,
  gte,
  inArray,
  lte,
  payment,
  section,
  sql,
  staffLeaveRequest,
  studentDue,
  studentLeaveRequest,
} from '@attloc/db';
import { authOf, requireRole } from '../../auth.js';
import { inSchool } from '../../context.js';
import { dayList } from '../attendance/checkin.js';
import { canDecide } from '../enquiries/routes.js';
import { todayIst } from '../fees/util.js';

/*
 * Office dashboard (FR-DSH-01/02): today at a glance for Admins and Accountants, used by
 * the web home page and the short office app (H1). Money in paise. The "to do" counts
 * are only the things this person can act on.
 */

const OFFICE = requireRole(['admin', 'accountant']);

export async function dashboardRoutes(app: FastifyInstance) {
  app.get('/dashboard', { preHandler: OFFICE }, async (req) => {
    const auth = authOf(req);
    const isAdmin = auth.roles.includes('admin');
    const today = todayIst();
    const monthStart = `${today.slice(0, 7)}-01`;
    return inSchool(app, req, async (tx) => {
      // Student attendance: sections of the current year, and which are marked today.
      const [year] = await tx
        .select({ id: academicYear.id })
        .from(academicYear)
        .where(and(lte(academicYear.startsOn, today), gte(academicYear.endsOn, today)));
      const sections = year ? await tx.$count(section, eq(section.academicYearId, year.id)) : 0;
      const days = await tx
        .select({
          present: attendanceDay.presentCount,
          absent: attendanceDay.absentCount,
          late: attendanceDay.lateCount,
          leave: attendanceDay.leaveCount,
        })
        .from(attendanceDay)
        .where(and(eq(attendanceDay.onDate, today), eq(attendanceDay.status, 'submitted')));
      const sum = (k: 'present' | 'absent' | 'late' | 'leave') =>
        days.reduce((t, d) => t + d[k], 0);

      // Staff: today's state of every active staff member.
      const staffDay = await dayList(tx, today);
      const staffCount = (s: string[]) => staffDay.staff.filter((p) => s.includes(p.status)).length;

      // Fees: collected today and this month (completed payments), dues still open.
      const collected = async (from: string) => {
        const [r] = await tx
          .select({ total: sql<string>`coalesce(sum(${payment.amountPaise}), 0)` })
          .from(payment)
          .where(
            and(
              eq(payment.status, 'completed'),
              gte(payment.paidOn, from),
              lte(payment.paidOn, today),
            ),
          );
        return Number(r?.total ?? 0);
      };
      const owed = sql`${studentDue.amountPaise} + ${studentDue.lateFeePaise} - ${studentDue.paidPaise} - ${studentDue.concessionPaise}`;
      const [dues] = await tx
        .select({
          outstanding: sql<string>`coalesce(sum(${owed}), 0)`,
          overdue: sql<string>`coalesce(sum(${owed}) filter (where ${studentDue.dueOn} < ${today}::date), 0)`,
        })
        .from(studentDue)
        .where(inArray(studentDue.status, ['open', 'part_paid']));

      // To do.
      const todo = {
        studentLeave: isAdmin
          ? await tx.$count(studentLeaveRequest, eq(studentLeaveRequest.status, 'waiting'))
          : 0,
        staffLeave: isAdmin
          ? await tx.$count(staffLeaveRequest, eq(staffLeaveRequest.status, 'waiting'))
          : 0,
        phones: isAdmin
          ? await tx.$count(checkinDevice, eq(checkinDevice.status, 'pending_approval'))
          : 0,
        admissions: (await canDecide(tx, req))
          ? await tx.$count(enquiry, eq(enquiry.status, 'with_principal'))
          : 0,
        concerns: isAdmin
          ? await tx.$count(concern, inArray(concern.status, ['open', 'in_progress']))
          : 0,
      };

      const p = await currentPlan(tx, auth.schoolId, today);
      return {
        date: today,
        students: {
          sections,
          sectionsMarked: days.length,
          present: sum('present'),
          absent: sum('absent'),
          late: sum('late'),
          leave: sum('leave'),
        },
        staff: {
          offReason: staffDay.offReason,
          total: staffDay.staff.length,
          in: staffCount(['present', 'late']),
          late: staffCount(['late']),
          leave: staffCount(['leave', 'half_day_leave']),
          notIn: staffCount(['not_in', 'absent']),
        },
        fees: {
          todayPaise: await collected(today),
          monthPaise: await collected(monthStart),
          outstandingPaise: Number(dues?.outstanding ?? 0),
          overduePaise: Number(dues?.overdue ?? 0),
        },
        todo,
        plan: {
          name: p.name,
          status: p.status,
          endsOn: p.endsOn,
          studentLimit: p.studentLimit,
          students: await countedStudents(tx, auth.schoolId),
        },
      };
    });
  });
}
