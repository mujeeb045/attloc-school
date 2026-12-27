import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  academicYear,
  and,
  asc,
  desc,
  eq,
  gte,
  holiday,
  inArray,
  leaveBalance,
  leaveBalanceAdjustment,
  leaveType,
  lte,
  school,
  schoolClass,
  schoolMembership,
  section,
  sectionCover,
  sql,
  staffLeaveRequest,
  staffMember,
  userAccount,
  type Tx,
} from '@attloc/db';
import { weeklyOff, type SaturdayRule } from '@attloc/shared';
import { authOf, requireRole, STAFF, type Auth } from '../../auth.js';
import { audit, inSchool, stamp } from '../../context.js';
import { AppError, badRequest, notFound } from '../../errors.js';
import { idParam, isoDate } from '../setup/common.js';
import { todayIst } from '../fees/util.js';
import { ownUpload, sendFile } from '../../uploads.js';

/*
 * Staff leave (FR-ATT-08). Each school sets its leave types and yearly days. Staff apply
 * for themselves; an Admin approves or rejects, never their own. A school with one Admin
 * has that Admin's own leave recorded at once (and audited). Admins can also record leave
 * for anyone, including staff who do not sign in. Days over the balance are loss of pay.
 * When a class teacher is away, an Admin picks a cover teacher who may mark the section.
 */

const ADMIN = requireRole(['admin']);
const ANY_STAFF = requireRole(STAFF);
const COUNTED = ['approved', 'recorded'] as const;

const DEFAULT_TYPES = [
  { code: 'CL', name: 'Casual leave', daysPerYear: 12, carryForwardMax: 0, paid: true },
  { code: 'SL', name: 'Sick leave', daysPerYear: 10, carryForwardMax: 0, paid: true },
  { code: 'LOP', name: 'Leave without pay', daysPerYear: 0, carryForwardMax: 0, paid: false },
];

const addDays = (d: string, n: number) =>
  new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The first day of the leave year a date falls in. */
export function leaveYearStart(date: string, startMonth: number) {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  return `${m < startMonth ? y - 1 : y}-${String(startMonth).padStart(2, '0')}-01`;
}
const nextYear = (start: string) => `${Number(start.slice(0, 4)) + 1}${start.slice(4)}`;

async function startMonthOf(tx: Tx, schoolId: string) {
  const [s] = await tx
    .select({ m: school.leaveYearStartMonth })
    .from(school)
    .where(eq(school.id, schoolId));
  return s?.m ?? 4;
}

/** Why staff are off on a date (Sunday, Saturday rule, staff holiday), or null. */
export async function staffOffReason(tx: Tx, date: string): Promise<string | null> {
  const [year] = await tx
    .select({ rule: academicYear.saturdayRule })
    .from(academicYear)
    .where(and(lte(academicYear.startsOn, date), gte(academicYear.endsOn, date)));
  const off = weeklyOff(date, (year?.rule ?? 'all_working') as SaturdayRule);
  if (off === 'sunday') return 'Sunday';
  if (off === 'saturday') return 'Saturday holiday';
  const [h] = await tx
    .select({ name: holiday.name })
    .from(holiday)
    .where(
      and(
        lte(holiday.fromDate, date),
        gte(holiday.toDate, date),
        inArray(holiday.audience, ['everyone', 'staff']),
        sql`cardinality(${holiday.classIds}) = 0`,
      ),
    )
    .limit(1);
  return h ? `Holiday: ${h.name}` : null;
}

/** Working days a leave takes: Sundays, Saturdays off and staff holidays are not counted. */
async function leaveDays(tx: Tx, from: string, to: string, part: string) {
  if (part !== 'full') return (await staffOffReason(tx, from)) ? 0 : 0.5;
  let n = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) if (!(await staffOffReason(tx, d))) n += 1;
  return n;
}

async function typesOf(tx: Tx, auth: Auth) {
  let rows = await tx.select().from(leaveType).orderBy(asc(leaveType.createdAt));
  if (rows.length === 0) {
    rows = await tx
      .insert(leaveType)
      .values(
        DEFAULT_TYPES.map((t) => ({
          ...t,
          schoolId: auth.schoolId,
          createdBy: auth.userId,
          updatedBy: auth.userId,
        })),
      )
      .onConflictDoNothing()
      .returning();
    if (rows.length === 0) rows = await tx.select().from(leaveType);
  }
  return rows;
}

type Balance = typeof leaveBalance.$inferSelect;
const remainingOf = (b: Balance) =>
  Math.round((b.entitled + b.carriedForward + b.adjusted - b.used) * 10) / 10;

/** The balance row for a person, type and leave year; made on first use. */
async function balanceFor(
  tx: Tx,
  auth: Auth,
  staffMemberId: string,
  type: typeof leaveType.$inferSelect,
  yearStart: string,
): Promise<Balance> {
  const find = async (start: string) =>
    (
      await tx
        .select()
        .from(leaveBalance)
        .where(
          and(
            eq(leaveBalance.staffMemberId, staffMemberId),
            eq(leaveBalance.leaveTypeId, type.id),
            eq(leaveBalance.leaveYearStart, start),
          ),
        )
    )[0];
  const found = await find(yearStart);
  if (found) return found;
  const prevStart = `${Number(yearStart.slice(0, 4)) - 1}${yearStart.slice(4)}`;
  const prev = await find(prevStart);
  const carried = prev ? Math.min(Math.max(remainingOf(prev), 0), type.carryForwardMax) : 0;
  await tx
    .insert(leaveBalance)
    .values({
      schoolId: auth.schoolId,
      staffMemberId,
      leaveTypeId: type.id,
      leaveYearStart: yearStart,
      entitled: type.daysPerYear,
      carriedForward: carried,
      createdBy: auth.userId,
      updatedBy: auth.userId,
    })
    .onConflictDoNothing();
  return (await find(yearStart))!;
}

async function myStaff(tx: Tx, auth: Auth) {
  const [me] = await tx
    .select()
    .from(staffMember)
    .where(and(eq(staffMember.membershipId, auth.membershipId), eq(staffMember.status, 'active')));
  return me ?? null;
}

async function otherActiveAdmins(tx: Tx, auth: Auth) {
  const rows = await tx
    .select({ id: schoolMembership.id })
    .from(schoolMembership)
    .where(
      and(
        eq(schoolMembership.status, 'active'),
        sql`'admin' = any(${schoolMembership.roles})`,
        sql`${schoolMembership.id} <> ${auth.membershipId}`,
      ),
    );
  return rows.length;
}

/** Sections a staff member is class teacher of this year (to pick a cover for). */
async function classTeacherSections(tx: Tx, membershipId: string | null, onDate: string) {
  if (!membershipId) return [];
  return tx
    .select({ id: section.id, name: section.name, className: schoolClass.name })
    .from(section)
    .innerJoin(schoolClass, eq(schoolClass.id, section.classId))
    .innerJoin(academicYear, eq(academicYear.id, section.academicYearId))
    .where(
      and(
        eq(section.classTeacherMembershipId, membershipId),
        lte(academicYear.startsOn, onDate),
        gte(academicYear.endsOn, onDate),
      ),
    )
    .orderBy(asc(schoolClass.sortOrder), asc(section.name));
}

async function requestRows(tx: Tx, where: ReturnType<typeof and>) {
  const rows = await tx
    .select({
      id: staffLeaveRequest.id,
      staffMemberId: staffLeaveRequest.staffMemberId,
      staffName: staffMember.name,
      jobTitle: staffMember.jobTitle,
      membershipId: staffMember.membershipId,
      leaveTypeId: staffLeaveRequest.leaveTypeId,
      leaveTypeCode: leaveType.code,
      leaveTypeName: leaveType.name,
      fromDate: staffLeaveRequest.fromDate,
      toDate: staffLeaveRequest.toDate,
      dayPart: staffLeaveRequest.dayPart,
      days: staffLeaveRequest.days,
      lossOfPayDays: staffLeaveRequest.lossOfPayDays,
      reason: staffLeaveRequest.reason,
      hasAttachment: sql<boolean>`${staffLeaveRequest.attachmentFileId} is not null`,
      status: staffLeaveRequest.status,
      decisionNote: staffLeaveRequest.decisionNote,
      decidedByName: userAccount.displayName,
      createdAt: staffLeaveRequest.createdAt,
    })
    .from(staffLeaveRequest)
    .innerJoin(staffMember, eq(staffMember.id, staffLeaveRequest.staffMemberId))
    .innerJoin(leaveType, eq(leaveType.id, staffLeaveRequest.leaveTypeId))
    .leftJoin(userAccount, eq(userAccount.id, staffLeaveRequest.approverUserId))
    .where(where)
    .orderBy(desc(staffLeaveRequest.fromDate), desc(staffLeaveRequest.createdAt))
    .limit(500);
  const ids = rows.map((r) => r.id);
  const covers = ids.length
    ? await tx
        .select({
          requestId: sectionCover.staffLeaveRequestId,
          sectionId: sectionCover.sectionId,
          sectionName: section.name,
          className: schoolClass.name,
          coverName: userAccount.displayName,
        })
        .from(sectionCover)
        .innerJoin(section, eq(section.id, sectionCover.sectionId))
        .innerJoin(schoolClass, eq(schoolClass.id, section.classId))
        .innerJoin(schoolMembership, eq(schoolMembership.id, sectionCover.coverMembershipId))
        .innerJoin(userAccount, eq(userAccount.id, schoolMembership.userId))
        .where(inArray(sectionCover.staffLeaveRequestId, ids))
    : [];
  return rows.map(({ membershipId: _m, ...r }) => ({
    ...r,
    covers: covers.filter((c) => c.requestId === r.id).map(({ requestId: _r, ...c }) => c),
  }));
}

/** Charge (or give back) a leave's days to the balance; returns the loss-of-pay days. */
async function charge(
  tx: Tx,
  auth: Auth,
  r: typeof staffLeaveRequest.$inferSelect,
  direction: 1 | -1,
) {
  const [type] = await tx.select().from(leaveType).where(eq(leaveType.id, r.leaveTypeId));
  const start = leaveYearStart(r.fromDate, await startMonthOf(tx, auth.schoolId));
  const b = await balanceFor(tx, auth, r.staffMemberId, type!, start);
  let lop = r.lossOfPayDays;
  if (direction === 1) {
    lop = type!.paid ? Math.max(0, r.days - Math.max(remainingOf(b), 0)) : r.days;
  }
  const fromBalance = type!.paid ? r.days - lop : 0;
  await tx
    .update(leaveBalance)
    .set({ used: sql`${leaveBalance.used} + ${direction * fromBalance}`, updatedBy: auth.userId })
    .where(eq(leaveBalance.id, b.id));
  return lop;
}

const coversInput = z
  .array(z.object({ sectionId: z.uuid(), coverMembershipId: z.uuid() }))
  .max(10)
  .default([]);

async function addCovers(
  tx: Tx,
  auth: Auth,
  covers: z.infer<typeof coversInput>,
  range: {
    fromDate: string;
    toDate: string;
    requestId: string | null;
    awayMembershipId?: string | null;
  },
) {
  for (const c of covers) {
    const [m] = await tx
      .select({ id: schoolMembership.id, roles: schoolMembership.roles })
      .from(schoolMembership)
      .where(
        and(
          eq(schoolMembership.id, c.coverMembershipId),
          sql`${schoolMembership.status} <> 'deactivated'`,
        ),
      );
    if (!m || !m.roles.some((x) => x === 'teacher' || x === 'admin')) {
      throw badRequest('The cover must be an active teacher.');
    }
    if (range.awayMembershipId && m.id === range.awayMembershipId) {
      throw badRequest('The person on leave cannot cover their own section.');
    }
    const [s] = await tx
      .select({ id: section.id })
      .from(section)
      .where(eq(section.id, c.sectionId));
    if (!s) throw notFound('Section');
    await tx.insert(sectionCover).values({
      schoolId: auth.schoolId,
      sectionId: c.sectionId,
      fromDate: range.fromDate,
      toDate: range.toDate,
      coverMembershipId: c.coverMembershipId,
      staffLeaveRequestId: range.requestId,
      assignedBy: auth.userId,
      createdBy: auth.userId,
      updatedBy: auth.userId,
    });
  }
}

/** Sections a teacher covers on a date (they may mark them like a class teacher). */
export async function coveredSectionIds(tx: Tx, membershipId: string, date: string) {
  const rows = await tx
    .select({ id: sectionCover.sectionId })
    .from(sectionCover)
    .where(
      and(
        eq(sectionCover.coverMembershipId, membershipId),
        lte(sectionCover.fromDate, date),
        gte(sectionCover.toDate, date),
      ),
    );
  return rows.map((r) => r.id);
}

const applyInput = z
  .object({
    staffMemberId: z.uuid().optional(),
    leaveTypeId: z.uuid(),
    fromDate: isoDate,
    toDate: isoDate.optional(),
    dayPart: z.enum(['full', 'first_half', 'second_half']).default('full'),
    reason: z.string().trim().min(3).max(300),
    /** Medical certificate or letter, uploaded first (POST /uploads?kind=leave_document). */
    attachmentFileId: z.uuid().optional(),
    covers: coversInput,
  })
  .refine((v) => !v.toDate || v.toDate >= v.fromDate, {
    message: 'The last day is before the first day.',
    path: ['toDate'],
  })
  .refine((v) => v.dayPart === 'full' || !v.toDate || v.toDate === v.fromDate, {
    message: 'A half-day leave is for one day only.',
    path: ['dayPart'],
  });

const typeInput = z.object({
  name: z.string().trim().min(2).max(60),
  code: z.string().trim().min(1).max(8),
  daysPerYear: z.number().min(0).max(365).multipleOf(0.5),
  carryForwardMax: z.number().min(0).max(365).multipleOf(0.5).default(0),
  paid: z.boolean().default(true),
  halfDayAllowed: z.boolean().default(true),
});

export function registerStaffLeave(app: FastifyInstance) {
  app.get('/leave-types', { preHandler: ANY_STAFF }, async (req) => {
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => ({
      types: await typesOf(tx, auth),
      leaveYearStartMonth: await startMonthOf(tx, auth.schoolId),
    }));
  });

  app.post('/leave-types', { preHandler: ADMIN }, async (req, reply) => {
    const input = typeInput.parse(req.body);
    const auth = authOf(req);
    const row = await inSchool(app, req, async (tx) => {
      await typesOf(tx, auth);
      const [dup] = await tx
        .select({ id: leaveType.id })
        .from(leaveType)
        .where(sql`lower(${leaveType.code}) = lower(${input.code})`);
      if (dup) throw badRequest('A leave type with this short code already exists.');
      const [t] = await tx
        .insert(leaveType)
        .values({ ...input, schoolId: auth.schoolId, ...stamp(req, 'create') })
        .returning();
      await audit(tx, req, 'create', 'leave_type', t!.id, input);
      return t;
    });
    return reply.code(201).send(row);
  });

  app.patch('/leave-types/:id', { preHandler: ADMIN }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = typeInput
      .partial()
      .extend({ status: z.enum(['active', 'off']).optional() })
      .parse(req.body);
    return inSchool(app, req, async (tx) => {
      const [t] = await tx
        .update(leaveType)
        .set({ ...input, ...stamp(req, 'update') })
        .where(eq(leaveType.id, id))
        .returning();
      if (!t) throw notFound('Leave type');
      await audit(tx, req, 'update', 'leave_type', id, input);
      return t;
    });
  });

  app.put('/leave-settings', { preHandler: ADMIN }, async (req) => {
    const input = z
      .object({ leaveYearStartMonth: z.number().int().min(1).max(12) })
      .parse(req.body);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      await tx
        .update(school)
        .set({ leaveYearStartMonth: input.leaveYearStartMonth })
        .where(eq(school.id, auth.schoolId));
      await audit(tx, req, 'update', 'school', auth.schoolId, input);
      return input;
    });
  });

  /** Balances for this leave year: your own, or anyone's for an Admin or Accountant. */
  app.get('/leave-balances', { preHandler: ANY_STAFF }, async (req) => {
    const q = z
      .object({ staffMemberId: z.uuid().optional(), date: isoDate.optional() })
      .parse(req.query);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const office = auth.roles.includes('admin') || auth.roles.includes('accountant');
      const me = await myStaff(tx, auth);
      const who = q.staffMemberId ?? me?.id;
      if (!who) return { yearStart: null, balances: [] };
      if (!office && who !== me?.id) {
        throw new AppError(403, 'forbidden', 'You can see only your own leave.');
      }
      const start = leaveYearStart(q.date ?? todayIst(), await startMonthOf(tx, auth.schoolId));
      const types = (await typesOf(tx, auth)).filter((t) => t.status === 'active');
      const balances = [];
      for (const t of types) {
        const b = await balanceFor(tx, auth, who, t, start);
        const [lop] = (await tx
          .select({ n: sql<number>`coalesce(sum(${staffLeaveRequest.lossOfPayDays}), 0)::float` })
          .from(staffLeaveRequest)
          .where(
            and(
              eq(staffLeaveRequest.staffMemberId, who),
              eq(staffLeaveRequest.leaveTypeId, t.id),
              inArray(staffLeaveRequest.status, [...COUNTED]),
              gte(staffLeaveRequest.fromDate, start),
              lte(staffLeaveRequest.fromDate, addDays(nextYear(start), -1)),
            ),
          )) as [{ n: number }];
        balances.push({
          leaveTypeId: t.id,
          code: t.code,
          name: t.name,
          paid: t.paid,
          entitled: b.entitled,
          carriedForward: b.carriedForward,
          adjusted: b.adjusted,
          used: b.used,
          remaining: remainingOf(b),
          lossOfPay: lop.n,
        });
      }
      return { yearStart: start, balances };
    });
  });

  app.post('/leave-balances/adjust', { preHandler: ADMIN }, async (req) => {
    const input = z
      .object({
        staffMemberId: z.uuid(),
        leaveTypeId: z.uuid(),
        days: z
          .number()
          .min(-365)
          .max(365)
          .multipleOf(0.5)
          .refine((n) => n !== 0),
        reason: z.string().trim().min(3).max(200),
      })
      .parse(req.body);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const [t] = await tx.select().from(leaveType).where(eq(leaveType.id, input.leaveTypeId));
      if (!t) throw notFound('Leave type');
      const start = leaveYearStart(todayIst(), await startMonthOf(tx, auth.schoolId));
      const b = await balanceFor(tx, auth, input.staffMemberId, t, start);
      await tx.insert(leaveBalanceAdjustment).values({
        schoolId: auth.schoolId,
        leaveBalanceId: b.id,
        days: input.days,
        reason: input.reason,
        adjustedBy: auth.userId,
      });
      const [n] = await tx
        .update(leaveBalance)
        .set({ adjusted: sql`${leaveBalance.adjusted} + ${input.days}`, updatedBy: auth.userId })
        .where(eq(leaveBalance.id, b.id))
        .returning();
      await audit(tx, req, 'update', 'leave_balance', b.id, input);
      return { remaining: remainingOf(n!) };
    });
  });

  /** A leave's letter or certificate: the person on leave and Admins. */
  app.get('/staff-leave/:id/attachment', { preHandler: ANY_STAFF }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const [r] = await tx.select().from(staffLeaveRequest).where(eq(staffLeaveRequest.id, id));
      if (!r) throw notFound('Leave request');
      const me = await myStaff(tx, auth);
      if (!auth.roles.includes('admin') && r.staffMemberId !== me?.id) {
        throw new AppError(403, 'forbidden', 'You cannot see this leave request.');
      }
      return sendFile(app, tx, reply, r.attachmentFileId);
    });
  });

  app.post('/staff-leave', { preHandler: ANY_STAFF }, async (req, reply) => {
    const input = applyInput.parse(req.body);
    const auth = authOf(req);
    const isAdmin = auth.roles.includes('admin');
    const out = await inSchool(app, req, async (tx) => {
      const me = await myStaff(tx, auth);
      const forOther = !!input.staffMemberId && input.staffMemberId !== me?.id;
      if (forOther && !isAdmin) {
        throw new AppError(403, 'forbidden', 'Only an Admin can record leave for someone else.');
      }
      const who = forOther ? input.staffMemberId! : me?.id;
      if (!who) throw badRequest('Your staff record was not found. Ask an Admin.');
      const [person] = await tx.select().from(staffMember).where(eq(staffMember.id, who));
      if (!person) throw notFound('Staff member');
      const [type] = await tx.select().from(leaveType).where(eq(leaveType.id, input.leaveTypeId));
      if (!type || type.status !== 'active') throw badRequest('Choose a leave type in use.');
      if (input.dayPart !== 'full' && !type.halfDayAllowed) {
        throw badRequest(`${type.name} cannot be taken as a half day.`);
      }
      const toDate = input.toDate ?? input.fromDate;
      if (input.fromDate < addDays(todayIst(), -30) && !isAdmin) {
        throw badRequest('Leave more than 30 days back must be recorded by an Admin.');
      }
      if (toDate > addDays(input.fromDate, 90)) throw badRequest('A leave can be at most 90 days.');
      const month = await startMonthOf(tx, auth.schoolId);
      if (leaveYearStart(input.fromDate, month) !== leaveYearStart(toDate, month)) {
        throw badRequest(
          'This leave crosses into a new leave year. Apply for each part separately.',
        );
      }
      const days = await leaveDays(tx, input.fromDate, toDate, input.dayPart);
      if (days === 0) throw badRequest('These days are holidays or weekly offs for staff.');
      const [overlap] = await tx
        .select({ id: staffLeaveRequest.id })
        .from(staffLeaveRequest)
        .where(
          and(
            eq(staffLeaveRequest.staffMemberId, who),
            inArray(staffLeaveRequest.status, ['waiting', 'approved', 'recorded']),
            lte(staffLeaveRequest.fromDate, toDate),
            gte(staffLeaveRequest.toDate, input.fromDate),
          ),
        );
      if (overlap) throw badRequest('There is already a leave for some of these days.');
      if (input.attachmentFileId) {
        await ownUpload(tx, auth, input.attachmentFileId, 'leave_document');
      }

      // An Admin recording someone else's leave approves it; a lone Admin's own is recorded.
      const status: 'waiting' | 'approved' | 'recorded' = forOther
        ? 'approved'
        : isAdmin && (await otherActiveAdmins(tx, auth)) === 0
          ? 'recorded'
          : 'waiting';
      const [row] = await tx
        .insert(staffLeaveRequest)
        .values({
          schoolId: auth.schoolId,
          staffMemberId: who,
          leaveTypeId: type.id,
          fromDate: input.fromDate,
          toDate,
          dayPart: input.dayPart,
          days,
          reason: input.reason,
          attachmentFileId: input.attachmentFileId ?? null,
          status,
          appliedByUserId: auth.userId,
          approverUserId: status === 'waiting' ? null : auth.userId,
          decidedAt: status === 'waiting' ? null : new Date(),
          ...stamp(req, 'create'),
        })
        .returning();
      if (status !== 'waiting') {
        const lop = await charge(tx, auth, row!, 1);
        await tx
          .update(staffLeaveRequest)
          .set({ lossOfPayDays: lop })
          .where(eq(staffLeaveRequest.id, row!.id));
        if (isAdmin && input.covers.length) {
          await addCovers(tx, auth, input.covers, {
            fromDate: input.fromDate,
            toDate,
            requestId: row!.id,
            awayMembershipId: person.membershipId,
          });
        }
      }
      await audit(
        tx,
        req,
        status === 'approved' ? 'approve' : 'create',
        'staff_leave_request',
        row!.id,
        {
          staffMemberId: who,
          fromDate: input.fromDate,
          toDate,
          days,
          status,
          ownLeaveWithoutApprover: status === 'recorded',
        },
      );
      return (await requestRows(tx, eq(staffLeaveRequest.id, row!.id)))[0];
    });
    return reply.code(201).send(out);
  });

  /** Requests: your own, or everyone's for an Admin or Accountant (with a date range). */
  app.get('/staff-leave', { preHandler: ANY_STAFF }, async (req) => {
    const q = z
      .object({
        status: z
          .enum(['waiting', 'approved', 'rejected', 'cancelled', 'recorded', 'all'])
          .default('all'),
        staffMemberId: z.uuid().optional(),
        from: isoDate.optional(),
        to: isoDate.optional(),
        mine: z.enum(['1', 'true']).optional(),
      })
      .parse(req.query);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const office = auth.roles.includes('admin') || auth.roles.includes('accountant');
      const me = await myStaff(tx, auth);
      let who = q.staffMemberId;
      if (!office || q.mine) who = me?.id;
      if ((!office || q.mine) && !who) return { requests: [] };
      if (!office && q.staffMemberId && q.staffMemberId !== me?.id) {
        throw new AppError(403, 'forbidden', 'You can see only your own leave.');
      }
      const rows = await requestRows(
        tx,
        and(
          who ? eq(staffLeaveRequest.staffMemberId, who) : undefined,
          q.status === 'all' ? undefined : eq(staffLeaveRequest.status, q.status),
          q.to ? lte(staffLeaveRequest.fromDate, q.to) : undefined,
          q.from ? gte(staffLeaveRequest.toDate, q.from) : undefined,
        ),
      );
      // For waiting requests, the sections the person teaches (to pick a cover teacher).
      const withSections = [];
      for (const r of rows) {
        if (r.status !== 'waiting' || !auth.roles.includes('admin')) {
          withSections.push({ ...r, classTeacherOf: [] });
          continue;
        }
        const [p] = await tx
          .select({ m: staffMember.membershipId })
          .from(staffMember)
          .where(eq(staffMember.id, r.staffMemberId));
        withSections.push({
          ...r,
          classTeacherOf: await classTeacherSections(tx, p?.m ?? null, r.fromDate),
        });
      }
      return { requests: withSections };
    });
  });

  app.post('/staff-leave/:id/decide', { preHandler: ADMIN }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = z
      .object({
        approve: z.boolean(),
        note: z.string().trim().max(200).optional(),
        covers: coversInput,
      })
      .parse(req.body);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const [r] = await tx
        .select()
        .from(staffLeaveRequest)
        .where(eq(staffLeaveRequest.id, id))
        .for('update');
      if (!r) throw notFound('Leave request');
      const [person] = await tx
        .select()
        .from(staffMember)
        .where(eq(staffMember.id, r.staffMemberId));
      if (person?.membershipId === auth.membershipId) {
        throw new AppError(403, 'forbidden', 'Another Admin must decide your own leave.');
      }
      if (r.status !== 'waiting') throw badRequest('This request has already been decided.');
      if (!input.approve && !input.note) throw badRequest('Say why the leave is not approved.');
      let lop = 0;
      if (input.approve) {
        lop = await charge(tx, auth, r, 1);
        await addCovers(tx, auth, input.covers, {
          fromDate: r.fromDate,
          toDate: r.toDate,
          requestId: r.id,
          awayMembershipId: person?.membershipId,
        });
      }
      await tx
        .update(staffLeaveRequest)
        .set({
          status: input.approve ? 'approved' : 'rejected',
          approverUserId: auth.userId,
          decidedAt: new Date(),
          decisionNote: input.note ?? null,
          lossOfPayDays: lop,
          ...stamp(req, 'update'),
        })
        .where(eq(staffLeaveRequest.id, id));
      await audit(tx, req, input.approve ? 'approve' : 'reject', 'staff_leave_request', id, {
        note: input.note,
        lossOfPayDays: lop,
      });
      return (await requestRows(tx, eq(staffLeaveRequest.id, id)))[0];
    });
  });

  /** The person themselves (before it starts) or an Admin cancels; days go back to the balance. */
  app.post('/staff-leave/:id/cancel', { preHandler: ANY_STAFF }, async (req) => {
    const { id } = idParam.parse(req.params);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const [r] = await tx
        .select()
        .from(staffLeaveRequest)
        .where(eq(staffLeaveRequest.id, id))
        .for('update');
      if (!r) throw notFound('Leave request');
      const me = await myStaff(tx, auth);
      const own = me?.id === r.staffMemberId;
      const isAdmin = auth.roles.includes('admin');
      if (!own && !isAdmin) throw new AppError(403, 'forbidden', 'You cannot cancel this leave.');
      if (!['waiting', 'approved', 'recorded'].includes(r.status)) {
        throw badRequest('Only a waiting or approved leave can be cancelled.');
      }
      if (!isAdmin && r.status !== 'waiting' && r.fromDate <= todayIst()) {
        throw badRequest('This leave has started. Ask an Admin to change it.');
      }
      if (r.status !== 'waiting') await charge(tx, auth, r, -1);
      await tx.delete(sectionCover).where(eq(sectionCover.staffLeaveRequestId, id));
      await tx
        .update(staffLeaveRequest)
        .set({ status: 'cancelled', ...stamp(req, 'update') })
        .where(eq(staffLeaveRequest.id, id));
      await audit(tx, req, 'cancel', 'staff_leave_request', id);
      return (await requestRows(tx, eq(staffLeaveRequest.id, id)))[0];
    });
  });

  /** Who is away: approved leave in a month, for every member of staff to see. */
  app.get('/staff-leave/away', { preHandler: ANY_STAFF }, async (req) => {
    const q = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }).parse(req.query);
    return inSchool(app, req, async (tx) => {
      const first = `${q.month}-01`;
      const [y, m] = q.month.split('-').map(Number) as [number, number];
      const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
      const rows = await tx
        .select({
          id: staffLeaveRequest.id,
          staffName: staffMember.name,
          leaveTypeCode: leaveType.code,
          fromDate: staffLeaveRequest.fromDate,
          toDate: staffLeaveRequest.toDate,
          dayPart: staffLeaveRequest.dayPart,
        })
        .from(staffLeaveRequest)
        .innerJoin(staffMember, eq(staffMember.id, staffLeaveRequest.staffMemberId))
        .innerJoin(leaveType, eq(leaveType.id, staffLeaveRequest.leaveTypeId))
        .where(
          and(
            inArray(staffLeaveRequest.status, [...COUNTED]),
            lte(staffLeaveRequest.fromDate, last),
            gte(staffLeaveRequest.toDate, first),
          ),
        )
        .orderBy(asc(staffLeaveRequest.fromDate), asc(staffMember.name));
      return { month: q.month, away: rows };
    });
  });

  /** An Admin picks a cover teacher for a section, for a day or a few. */
  app.post('/section-covers', { preHandler: ADMIN }, async (req, reply) => {
    const input = z
      .object({
        sectionId: z.uuid(),
        coverMembershipId: z.uuid(),
        fromDate: isoDate,
        toDate: isoDate.optional(),
      })
      .parse(req.body);
    const auth = authOf(req);
    await inSchool(app, req, async (tx) => {
      const [s] = await tx
        .select({ t: section.classTeacherMembershipId })
        .from(section)
        .where(eq(section.id, input.sectionId));
      await addCovers(tx, auth, [input], {
        fromDate: input.fromDate,
        toDate: input.toDate ?? input.fromDate,
        requestId: null,
        awayMembershipId: s?.t,
      });
      await audit(tx, req, 'create', 'section_cover', input.sectionId, input);
    });
    return reply.code(201).send({ ok: true });
  });
}
