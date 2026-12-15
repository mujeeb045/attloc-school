import {
  createHash,
  createHmac,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify,
} from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import QRCode from 'qrcode';
import { z } from 'zod';
import {
  academicYear,
  and,
  asc,
  attendanceChange,
  checkinDevice,
  checkinDisplay,
  checkinEvent,
  desc,
  eq,
  gte,
  inArray,
  lte,
  school,
  staffAttendance,
  staffLeaveRequest,
  staffMember,
  withSchool,
  type Tx,
} from '@attloc/db';
import { datesOfMonth } from '@attloc/shared';
import { authOf, requireRole, STAFF, type Auth } from '../../auth.js';
import { audit, inSchool, stamp } from '../../context.js';
import { AppError, badRequest, notFound } from '../../errors.js';
import { idParam, isoDate } from '../setup/common.js';
import { todayIst } from '../fees/util.js';
import { staffOffReason } from './staff-leave.js';

/*
 * Staff attendance by QR (FR-ATT-09). See packages/db/src/schema/checkin.ts for the idea.
 * QR text: attloc-checkin:1:<displayId>:<window>:<code>, where window = 30-second slot of
 * server time and code = HMAC(display secret, displayId:window). The phone signs
 * "<QR text>|<staffMemberId>" with its P-256 key (ECDSA, SHA-256, DER, base64); the key
 * needs the phone's fingerprint or screen lock to sign, so a valid signature means the
 * person was there with their own phone.
 */

const WINDOW_MS = 30_000;
const SAME_SCAN_MINUTES = 2; // a second scan this soon is a double tap, not a check-out
const ADMIN = requireRole(['admin']);
const OFFICE = requireRole(['admin', 'accountant']);
const ANY_STAFF = requireRole(STAFF);

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const qrCode = (secret: string, displayId: string, window: number) =>
  createHmac('sha256', secret).update(`${displayId}:${window}`).digest('base64url').slice(0, 22);
export const qrText = (secret: string, displayId: string, window: number) =>
  `attloc-checkin:1:${displayId}:${window}:${qrCode(secret, displayId, window)}`;
export const windowOf = (ms: number) => Math.floor(ms / WINDOW_MS);

/** Minutes past midnight in India for a moment. */
const istMinutes = (d: Date) => {
  const t = new Date(d.getTime() + 330 * 60_000);
  return t.getUTCHours() * 60 + t.getUTCMinutes();
};
const timeMinutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
/** A moment from a date and "HH:MM" India time. */
const istMoment = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+05:30`);

async function yearOn(tx: Tx, date: string) {
  const [y] = await tx
    .select()
    .from(academicYear)
    .where(and(lte(academicYear.startsOn, date), gte(academicYear.endsOn, date)));
  return y ?? null;
}

async function myStaff(tx: Tx, auth: Auth) {
  const [me] = await tx
    .select()
    .from(staffMember)
    .where(and(eq(staffMember.membershipId, auth.membershipId), eq(staffMember.status, 'active')));
  return me ?? null;
}

/** The display a token belongs to, or null. Token: <schoolId>.<displayId>.<secret>. */
function parseDisplayToken(token: string | undefined) {
  const parts = (token ?? '').split('.');
  if (parts.length !== 3 || !z.uuid().safeParse(parts[0]).success) return null;
  if (!z.uuid().safeParse(parts[1]).success) return null;
  return { schoolId: parts[0]!, displayId: parts[1]!, secret: parts[2]! };
}

type Status = 'present' | 'late' | 'absent' | 'leave' | 'half_day_leave' | 'off' | 'not_in';

/** Each active staff member's state on a date: their record, else leave, else absent. */
export async function dayList(tx: Tx, date: string) {
  const people = await tx
    .select({ id: staffMember.id, name: staffMember.name, jobTitle: staffMember.jobTitle })
    .from(staffMember)
    .where(eq(staffMember.status, 'active'))
    .orderBy(asc(staffMember.name));
  const rows = await tx.select().from(staffAttendance).where(eq(staffAttendance.onDate, date));
  const leaves = await tx
    .select()
    .from(staffLeaveRequest)
    .where(
      and(
        inArray(staffLeaveRequest.status, ['approved', 'recorded']),
        lte(staffLeaveRequest.fromDate, date),
        gte(staffLeaveRequest.toDate, date),
      ),
    );
  const off = await staffOffReason(tx, date);
  const today = todayIst();
  return {
    offReason: off,
    staff: people.map((p) => {
      const r = rows.find((x) => x.staffMemberId === p.id);
      const l = leaves.find((x) => x.staffMemberId === p.id);
      let status: Status;
      if (r) status = r.status;
      else if (l) status = l.dayPart === 'full' ? 'leave' : 'half_day_leave';
      else if (off) status = 'off';
      else status = date < today ? 'absent' : 'not_in';
      return {
        staffMemberId: p.id,
        name: p.name,
        jobTitle: p.jobTitle,
        status,
        inAt: r?.inAt ?? null,
        outAt: r?.outAt ?? null,
        lateMinutes: r?.lateMinutes ?? 0,
        source: r?.source ?? null,
        reason: r?.reason ?? null,
        leaveType: l ? l.leaveTypeId : null,
      };
    }),
  };
}

const CODE: Record<Status, string> = {
  present: 'P',
  late: 'L',
  absent: 'A',
  leave: 'LV',
  half_day_leave: 'HL',
  off: '-',
  not_in: '',
};

export function registerCheckin(app: FastifyInstance) {
  /* ---- Displays: the office PC or tablet that shows the code ---- */

  app.get('/checkin/displays', { preHandler: ADMIN }, async (req) =>
    inSchool(app, req, async (tx) => ({
      displays: await tx
        .select({
          id: checkinDisplay.id,
          name: checkinDisplay.name,
          status: checkinDisplay.status,
          lastSeenAt: checkinDisplay.lastSeenAt,
        })
        .from(checkinDisplay)
        .orderBy(asc(checkinDisplay.createdAt)),
    })),
  );

  /** Make a display login. The token is shown once; the screen keeps it. */
  app.post('/checkin/displays', { preHandler: ADMIN }, async (req, reply) => {
    const input = z.object({ name: z.string().trim().min(2).max(60) }).parse(req.body);
    const auth = authOf(req);
    const secret = randomBytes(24).toString('base64url');
    const out = await inSchool(app, req, async (tx) => {
      const [d] = await tx
        .insert(checkinDisplay)
        .values({
          schoolId: auth.schoolId,
          name: input.name,
          tokenHash: sha256(secret),
          qrSecret: randomBytes(32).toString('base64url'),
          ...stamp(req, 'create'),
        })
        .returning();
      await audit(tx, req, 'create', 'checkin_display', d!.id, { name: input.name });
      return { id: d!.id, name: d!.name, token: `${auth.schoolId}.${d!.id}.${secret}` };
    });
    return reply.code(201).send(out);
  });

  app.post('/checkin/displays/:id/off', { preHandler: ADMIN }, async (req) => {
    const { id } = idParam.parse(req.params);
    return inSchool(app, req, async (tx) => {
      const [d] = await tx
        .update(checkinDisplay)
        .set({ status: 'off', ...stamp(req, 'update') })
        .where(eq(checkinDisplay.id, id))
        .returning();
      if (!d) throw notFound('Display');
      await audit(tx, req, 'update', 'checkin_display', id, { status: 'off' });
      return { id, status: d.status };
    });
  });

  /** The screen asks for the current code (no user sign-in; the display token instead). */
  app.get('/checkin/display/code', async (req) => {
    const t = parseDisplayToken(req.headers['x-display-token'] as string | undefined);
    if (!t) throw new AppError(401, 'display_token', 'This screen is not set up. Ask an Admin.');
    return withSchool(app.db, { schoolId: t.schoolId }, async (tx) => {
      const [d] = await tx.select().from(checkinDisplay).where(eq(checkinDisplay.id, t.displayId));
      const ok =
        d &&
        d.status === 'active' &&
        timingSafeEqual(Buffer.from(sha256(t.secret)), Buffer.from(d.tokenHash));
      if (!ok)
        throw new AppError(401, 'display_token', 'This screen was switched off. Ask an Admin.');
      await tx
        .update(checkinDisplay)
        .set({ lastSeenAt: new Date() })
        .where(eq(checkinDisplay.id, d.id));
      const [s] = await tx
        .select({ name: school.name })
        .from(school)
        .where(eq(school.id, t.schoolId));
      const now = Date.now();
      const w = windowOf(now);
      const text = qrText(d.qrSecret, d.id, w);
      return {
        schoolName: s?.name ?? '',
        displayName: d.name,
        text,
        svg: await QRCode.toString(text, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }),
        changesInMs: (w + 1) * WINDOW_MS - now,
      };
    });
  });

  /* ---- Phones: each staff member registers one ---- */

  app.post('/checkin/devices', { preHandler: ANY_STAFF }, async (req, reply) => {
    const input = z
      .object({ publicKey: z.string().min(40).max(400), deviceName: z.string().max(80).optional() })
      .parse(req.body);
    try {
      const k = createPublicKey({
        key: Buffer.from(input.publicKey, 'base64'),
        format: 'der',
        type: 'spki',
      });
      if (k.asymmetricKeyType !== 'ec') throw new Error('not ec');
    } catch {
      throw badRequest('This phone key could not be read.');
    }
    const auth = authOf(req);
    const out = await inSchool(app, req, async (tx) => {
      const me = await myStaff(tx, auth);
      if (!me) throw badRequest('Your staff record was not found. Ask an Admin.');
      // A newer request replaces an older one still waiting.
      await tx
        .update(checkinDevice)
        .set({ status: 'replaced', ...stamp(req, 'update') })
        .where(
          and(eq(checkinDevice.staffMemberId, me.id), eq(checkinDevice.status, 'pending_approval')),
        );
      const [d] = await tx
        .insert(checkinDevice)
        .values({
          schoolId: auth.schoolId,
          staffMemberId: me.id,
          publicKey: input.publicKey,
          deviceName: input.deviceName ?? null,
          ...stamp(req, 'create'),
        })
        .returning();
      await audit(tx, req, 'create', 'checkin_device', d!.id, { deviceName: input.deviceName });
      return { id: d!.id, status: d!.status };
    });
    return reply.code(201).send(out);
  });

  app.get('/checkin/devices', { preHandler: ADMIN }, async (req) => {
    const q = z
      .object({ status: z.enum(['pending_approval', 'approved', 'all']).default('all') })
      .parse(req.query);
    return inSchool(app, req, async (tx) => ({
      devices: await tx
        .select({
          id: checkinDevice.id,
          staffMemberId: checkinDevice.staffMemberId,
          staffName: staffMember.name,
          deviceName: checkinDevice.deviceName,
          status: checkinDevice.status,
          createdAt: checkinDevice.createdAt,
          decidedAt: checkinDevice.decidedAt,
        })
        .from(checkinDevice)
        .innerJoin(staffMember, eq(staffMember.id, checkinDevice.staffMemberId))
        .where(
          q.status === 'all'
            ? inArray(checkinDevice.status, ['pending_approval', 'approved'])
            : eq(checkinDevice.status, q.status),
        )
        .orderBy(asc(staffMember.name)),
    }));
  });

  /** Approving a phone makes it the person's only check-in phone. */
  app.post('/checkin/devices/:id/decide', { preHandler: ADMIN }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = z.object({ approve: z.boolean() }).parse(req.body);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const [d] = await tx
        .select()
        .from(checkinDevice)
        .where(eq(checkinDevice.id, id))
        .for('update');
      if (!d) throw notFound('Phone');
      if (d.status !== 'pending_approval') throw badRequest('This phone has already been decided.');
      if (input.approve) {
        await tx
          .update(checkinDevice)
          .set({ status: 'replaced', ...stamp(req, 'update') })
          .where(
            and(
              eq(checkinDevice.staffMemberId, d.staffMemberId),
              eq(checkinDevice.status, 'approved'),
            ),
          );
      }
      await tx
        .update(checkinDevice)
        .set({
          status: input.approve ? 'approved' : 'rejected',
          decidedBy: auth.userId,
          decidedAt: new Date(),
          ...stamp(req, 'update'),
        })
        .where(eq(checkinDevice.id, id));
      await audit(tx, req, input.approve ? 'approve' : 'reject', 'checkin_device', id);
      return { id, status: input.approve ? 'approved' : 'rejected' };
    });
  });

  /** For the app: my phone's state and today's record. */
  app.get('/checkin/me', { preHandler: ANY_STAFF }, async (req) => {
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const me = await myStaff(tx, auth);
      if (!me) return { staffMemberId: null, device: null, today: null };
      const [d] = await tx
        .select({
          id: checkinDevice.id,
          status: checkinDevice.status,
          deviceName: checkinDevice.deviceName,
        })
        .from(checkinDevice)
        .where(
          and(
            eq(checkinDevice.staffMemberId, me.id),
            inArray(checkinDevice.status, ['pending_approval', 'approved', 'rejected']),
          ),
        )
        .orderBy(desc(checkinDevice.createdAt))
        .limit(1);
      const [today] = await tx
        .select()
        .from(staffAttendance)
        .where(
          and(eq(staffAttendance.staffMemberId, me.id), eq(staffAttendance.onDate, todayIst())),
        );
      return { staffMemberId: me.id, device: d ?? null, today: today ?? null };
    });
  });

  /* ---- Scanning ---- */

  app.post('/checkin/scan', { preHandler: ANY_STAFF }, async (req) => {
    const input = z
      .object({ text: z.string().max(200), deviceId: z.uuid(), signature: z.string().max(400) })
      .parse(req.body);
    const auth = authOf(req);
    // Rejections are logged in their own transaction, then reported.
    const log = (row: Partial<typeof checkinEvent.$inferInsert> & { rejectReason: string }) =>
      inSchool(app, req, (tx) =>
        tx.insert(checkinEvent).values({ schoolId: auth.schoolId, result: 'rejected', ...row }),
      );
    const MESSAGES: Record<string, string> = {
      bad_code: 'This is not an Attloc check-in code.',
      expired_code: 'The code changed. Scan the screen again.',
      wrong_phone: 'This phone is not your registered check-in phone.',
      not_verified: 'Your fingerprint or screen lock could not be confirmed.',
      already_in: 'You are already checked in.',
      already_out: 'You have already checked out today.',
    };
    const reject = async (reason: string, row: Partial<typeof checkinEvent.$inferInsert> = {}) => {
      await log({ ...row, rejectReason: reason });
      throw new AppError(400, reason, MESSAGES[reason] ?? 'Check-in failed.');
    };

    const now = new Date();
    const parts = input.text.split(':');
    if (parts.length !== 5 || parts[0] !== 'attloc-checkin' || parts[1] !== '1') {
      return reject('bad_code');
    }
    const [, , displayId, w, code] = parts as [string, string, string, string, string];
    const window = Number(w);
    if (!z.uuid().safeParse(displayId).success || !Number.isSafeInteger(window)) {
      return reject('bad_code');
    }

    const checked = await inSchool(app, req, async (tx) => {
      const me = await myStaff(tx, auth);
      const [d] = await tx.select().from(checkinDisplay).where(eq(checkinDisplay.id, displayId));
      const [dev] = me
        ? await tx
            .select()
            .from(checkinDevice)
            .where(
              and(eq(checkinDevice.id, input.deviceId), eq(checkinDevice.staffMemberId, me.id)),
            )
        : [];
      return { me, d, dev };
    });
    const base = {
      staffMemberId: checked.me?.id ?? null,
      checkinDeviceId: checked.dev?.id ?? null,
      displayId: checked.d?.id ?? null,
      qrWindow: window,
    };
    if (!checked.me) throw badRequest('Your staff record was not found. Ask an Admin.');
    if (!checked.d || checked.d.status !== 'active') return reject('bad_code', base);
    const expected = qrCode(checked.d.qrSecret, checked.d.id, window);
    if (
      expected.length !== code.length ||
      !timingSafeEqual(Buffer.from(expected), Buffer.from(code))
    ) {
      return reject('bad_code', base);
    }
    // The code on screen and the one before it (a scan can straddle the change).
    const current = windowOf(now.getTime());
    if (window !== current && window !== current - 1) return reject('expired_code', base);
    if (!checked.dev || checked.dev.status !== 'approved') return reject('wrong_phone', base);
    let signed: boolean;
    try {
      signed = verify(
        'sha256',
        Buffer.from(`${input.text}|${checked.me.id}`),
        { key: Buffer.from(checked.dev.publicKey, 'base64'), format: 'der', type: 'spki' },
        Buffer.from(input.signature, 'base64'),
      );
    } catch {
      signed = false;
    }
    if (!signed) return reject('not_verified', base);

    const me = checked.me;
    const today = todayIst();
    const result = await inSchool(app, req, async (tx) => {
      const [row] = await tx
        .select()
        .from(staffAttendance)
        .where(and(eq(staffAttendance.staffMemberId, me.id), eq(staffAttendance.onDate, today)))
        .for('update');
      let kind: 'in' | 'out';
      let saved: typeof staffAttendance.$inferSelect;
      if (!row || !row.inAt) {
        const year = await yearOn(tx, today);
        const start = year?.staffStartTime ? timeMinutes(year.staffStartTime) : null;
        const late = start !== null ? Math.max(0, istMinutes(now) - start) : 0;
        const isLate = start !== null && late > (year?.lateAfterMinutes ?? 10);
        const values = {
          status: isLate ? ('late' as const) : ('present' as const),
          inAt: now,
          lateMinutes: isLate ? late : 0,
          source: 'qr' as const,
          markedBy: auth.userId,
        };
        if (row) {
          [saved] = (await tx
            .update(staffAttendance)
            .set({ ...values, updatedBy: auth.userId })
            .where(eq(staffAttendance.id, row.id))
            .returning()) as [typeof saved];
        } else {
          [saved] = (await tx
            .insert(staffAttendance)
            .values({
              schoolId: auth.schoolId,
              staffMemberId: me.id,
              onDate: today,
              ...values,
              createdBy: auth.userId,
              updatedBy: auth.userId,
            })
            .returning()) as [typeof saved];
        }
        kind = 'in';
      } else if (row.outAt) {
        return { error: 'already_out' as const };
      } else if (now.getTime() - row.inAt.getTime() < SAME_SCAN_MINUTES * 60_000) {
        return { error: 'already_in' as const };
      } else {
        [saved] = (await tx
          .update(staffAttendance)
          .set({ outAt: now, updatedBy: auth.userId })
          .where(eq(staffAttendance.id, row.id))
          .returning()) as [typeof saved];
        kind = 'out';
      }
      await tx.insert(checkinEvent).values({
        schoolId: auth.schoolId,
        ...base,
        scannedAt: now,
        deviceVerified: true,
        kind,
        result: 'accepted',
      });
      return { kind, record: saved };
    });
    if ('error' in result) return reject(result.error!, { ...base, deviceVerified: true });
    return result;
  });

  /* ---- Office: the day, corrections, the monthly register ---- */

  app.get('/staff-attendance/daily', { preHandler: OFFICE }, async (req) => {
    const q = z.object({ date: isoDate.optional() }).parse(req.query);
    const date = q.date ?? todayIst();
    return inSchool(app, req, async (tx) => ({ date, ...(await dayList(tx, date)) }));
  });

  /** Mark or correct a day by hand: Admin only, a reason always, last 7 days. */
  app.put('/staff-attendance', { preHandler: ADMIN }, async (req) => {
    const input = z
      .object({
        staffMemberId: z.uuid(),
        date: isoDate,
        status: z.enum(['present', 'late', 'absent', 'leave', 'half_day_leave']),
        inTime: z
          .string()
          .regex(/^\d{2}:\d{2}$/)
          .optional(),
        outTime: z
          .string()
          .regex(/^\d{2}:\d{2}$/)
          .optional(),
        reason: z.string().trim().min(3).max(200),
      })
      .parse(req.body);
    const auth = authOf(req);
    const today = todayIst();
    if (input.date > today) throw badRequest('Attendance cannot be marked ahead.');
    const weekAgo = new Date(Date.parse(`${today}T00:00:00Z`) - 7 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    if (input.date < weekAgo) throw badRequest('Only the last 7 days can be changed here.');
    return inSchool(app, req, async (tx) => {
      const [p] = await tx
        .select()
        .from(staffMember)
        .where(eq(staffMember.id, input.staffMemberId));
      if (!p) throw notFound('Staff member');
      const before = (await dayList(tx, input.date)).staff.find((s) => s.staffMemberId === p.id);
      const [row] = await tx
        .select()
        .from(staffAttendance)
        .where(
          and(eq(staffAttendance.staffMemberId, p.id), eq(staffAttendance.onDate, input.date)),
        );
      const year = await yearOn(tx, input.date);
      const inAt = input.inTime ? istMoment(input.date, input.inTime) : (row?.inAt ?? null);
      const start = year?.staffStartTime ? timeMinutes(year.staffStartTime) : null;
      const lateMinutes =
        input.status === 'late' && inAt && start !== null
          ? Math.max(0, istMinutes(inAt) - start)
          : 0;
      const values = {
        status: input.status,
        inAt: input.status === 'absent' || input.status === 'leave' ? null : inAt,
        outAt: input.outTime ? istMoment(input.date, input.outTime) : (row?.outAt ?? null),
        lateMinutes,
        source: 'office' as const,
        markedBy: auth.userId,
        reason: input.reason,
      };
      const [saved] = row
        ? await tx
            .update(staffAttendance)
            .set({ ...values, updatedBy: auth.userId })
            .where(eq(staffAttendance.id, row.id))
            .returning()
        : await tx
            .insert(staffAttendance)
            .values({
              schoolId: auth.schoolId,
              staffMemberId: p.id,
              onDate: input.date,
              ...values,
              createdBy: auth.userId,
              updatedBy: auth.userId,
            })
            .returning();
      await tx.insert(attendanceChange).values({
        schoolId: auth.schoolId,
        kind: 'staff',
        staffAttendanceId: saved!.id,
        personId: p.id,
        oldStatus: before?.status ?? 'not_in',
        newStatus: input.status,
        reason: input.reason,
        changedBy: auth.userId,
      });
      await audit(tx, req, row ? 'update' : 'create', 'staff_attendance', saved!.id, input);
      return saved;
    });
  });

  /** Monthly register for payroll: a code per person per day and the totals. */
  app.get('/staff-attendance/register', { preHandler: OFFICE }, async (req) => {
    const q = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }).parse(req.query);
    return inSchool(app, req, async (tx) => {
      const today = todayIst();
      const dates = datesOfMonth(q.month).filter((d) => d <= today);
      const people = new Map<
        string,
        { staffMemberId: string; name: string; jobTitle: string | null; codes: string[] }
      >();
      const workingDays: string[] = [];
      for (const d of dates) {
        const day = await dayList(tx, d);
        if (!day.offReason) workingDays.push(d);
        for (const s of day.staff) {
          if (!people.has(s.staffMemberId)) {
            people.set(s.staffMemberId, {
              staffMemberId: s.staffMemberId,
              name: s.name,
              jobTitle: s.jobTitle,
              codes: [],
            });
          }
          people.get(s.staffMemberId)!.codes.push(CODE[s.status]);
        }
      }
      const rows = [...people.values()].map((p) => {
        const c = (code: string) => p.codes.filter((x) => x === code).length;
        const present = c('P') + c('L') + c('HL') * 0.5;
        const counted = c('P') + c('L') + c('A') + c('LV') + c('HL');
        return {
          ...p,
          present,
          late: c('L'),
          absent: c('A'),
          leave: c('LV') + c('HL') * 0.5,
          percent: counted ? Math.round((present / counted) * 1000) / 10 : null,
        };
      });
      return { month: q.month, dates, workingDays: workingDays.length, staff: rows };
    });
  });
}
