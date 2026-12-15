import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  academicYear,
  and,
  asc,
  enrolment,
  eq,
  inArray,
  performRollover,
  schoolClass,
  section,
  sql,
  student,
  undoRollover,
  UndoBlockedError,
  yearRollover,
  type Tx,
} from '@attloc/db';
import { ADMIN, authOf, requireRole } from '../../auth.js';
import { audit, inSchool, stamp } from '../../context.js';
import { AppError, badRequest } from '../../errors.js';

/*
 * Year rollover (FR-SET-06): plan who moves to which class next year, who repeats and who
 * leaves; confirm; it runs on the new year's first day (or at once if that day has come);
 * undo within 7 days. Admins only. Unpaid fees carry over once fees exist (WBS 1.4.4).
 */

const planInput = z.object({
  toYearId: z.uuid(),
  classMap: z.record(z.uuid(), z.uuid().nullable()),
  repeat: z.array(z.uuid()).max(5000).default([]),
  leave: z.array(z.uuid()).max(5000).default([]),
});

function todayIst(now = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

async function currentYear(tx: Tx) {
  const [y] = await tx.select().from(academicYear).where(eq(academicYear.isCurrent, true));
  if (!y) throw badRequest('Set up the current academic year first.');
  return y;
}

async function liveRollover(tx: Tx, fromYearId: string) {
  const [r] = await tx
    .select()
    .from(yearRollover)
    .where(and(eq(yearRollover.fromYearId, fromYearId), sql`${yearRollover.status} <> 'undone'`));
  return r ?? null;
}

export async function rolloverRoutes(app: FastifyInstance): Promise<void> {
  const admin = { preHandler: requireRole(ADMIN) };

  /** Everything the rollover page needs: the plan (or a proposal) and the students. */
  async function overview(tx: Tx, req: FastifyRequest, toYearIdAsked?: string) {
    // After a rollover has run, show it from the year it started from, so it can be undone.
    const [started] = await tx
      .select()
      .from(yearRollover)
      .where(eq(yearRollover.status, 'started'))
      .orderBy(sql`${yearRollover.startedAt} desc`)
      .limit(1);
    const from = started
      ? (await tx.select().from(academicYear).where(eq(academicYear.id, started.fromYearId)))[0]!
      : await currentYear(tx);
    const rollover = started ?? (await liveRollover(tx, from.id));
    const years = await tx.select().from(academicYear).orderBy(asc(academicYear.startsOn));
    const nextYears = years.filter((y) => y.startsOn > from.startsOn);
    const toYearId = rollover?.toYearId ?? toYearIdAsked ?? nextYears[0]?.id ?? null;

    const classes = await tx
      .select({ id: schoolClass.id, name: schoolClass.name, sortOrder: schoolClass.sortOrder })
      .from(schoolClass)
      .where(eq(schoolClass.status, 'active'))
      .orderBy(asc(schoolClass.sortOrder));
    const counts = await tx
      .select({ classId: enrolment.classId, n: sql<number>`count(*)::int` })
      .from(enrolment)
      .where(
        and(
          eq(enrolment.academicYearId, from.id),
          eq(enrolment.status, rollover?.status === 'started' ? 'promoted' : 'active'),
        ),
      )
      .groupBy(enrolment.classId);
    const countOf = new Map(counts.map((c) => [c.classId, c.n]));
    const newSections = toYearId
      ? await tx
          .select({ classId: section.classId, name: section.name })
          .from(section)
          .where(eq(section.academicYearId, toYearId))
      : [];

    const students = await tx
      .select({
        id: student.id,
        firstName: student.firstName,
        lastName: student.lastName,
        admissionNo: student.admissionNo,
        classId: enrolment.classId,
        sectionName: section.name,
      })
      .from(enrolment)
      .innerJoin(student, eq(student.id, enrolment.studentId))
      .leftJoin(section, eq(section.id, enrolment.sectionId))
      .where(and(eq(enrolment.academicYearId, from.id), eq(enrolment.status, 'active')))
      .orderBy(asc(student.firstName));
    const [joining] = toYearId
      ? ((await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(enrolment)
          .where(and(eq(enrolment.academicYearId, toYearId), eq(enrolment.status, 'joining')))) as [
          { n: number },
        ])
      : [{ n: 0 }];

    // Proposal: each class moves to the next one up; the top class leaves.
    const proposal: Record<string, string | null> = {};
    classes.forEach((c, i) => (proposal[c.id] = classes[i + 1]?.id ?? null));

    return {
      fromYear: { id: from.id, label: from.label, endsOn: from.endsOn },
      years: nextYears.map((y) => ({ id: y.id, label: y.label, startsOn: y.startsOn })),
      toYearId,
      rollover: rollover && {
        id: rollover.id,
        status: rollover.status,
        startsOn: rollover.startsOn,
        startedAt: rollover.startedAt,
        undoUntil: rollover.undoUntil,
        plan: rollover.plan,
        canUndo:
          rollover.status === 'started' && !!rollover.undoUntil && rollover.undoUntil > new Date(),
      },
      classes: classes.map((c) => ({
        id: c.id,
        name: c.name,
        students: countOf.get(c.id) ?? 0,
        proposedTo: proposal[c.id] ?? null,
        newSections: newSections.filter((s) => s.classId === c.id).map((s) => s.name),
      })),
      students,
      joiningNextYear: joining.n,
    };
  }

  app.get('/rollover', admin, async (req) => {
    const { toYearId } = z.object({ toYearId: z.uuid().optional() }).parse(req.query);
    return inSchool(app, req, (tx) => overview(tx, req, toYearId));
  });

  /** Save the plan as a draft. Changing a confirmed plan puts it back to draft. */
  app.put('/rollover', admin, async (req) => {
    const input = planInput.parse(req.body);
    return inSchool(app, req, async (tx) => {
      const from = await currentYear(tx);
      const [to] = await tx.select().from(academicYear).where(eq(academicYear.id, input.toYearId));
      if (!to || to.startsOn <= from.startsOn)
        throw badRequest('Choose a year after the current one.');
      const classIds = [
        ...new Set([
          ...Object.keys(input.classMap),
          ...Object.values(input.classMap).filter((v): v is string => !!v),
        ]),
      ];
      if (classIds.length) {
        const found = await tx
          .select({ id: schoolClass.id })
          .from(schoolClass)
          .where(inArray(schoolClass.id, classIds));
        if (found.length !== classIds.length)
          throw badRequest('A class in the plan was not found.');
      }
      const plan = { classMap: input.classMap, repeat: input.repeat, leave: input.leave };
      const existing = await liveRollover(tx, from.id);
      if (existing?.status === 'started') throw badRequest('This rollover has already run.');
      if (existing) {
        await tx
          .update(yearRollover)
          .set({
            toYearId: to.id,
            plan,
            status: 'draft',
            startsOn: to.startsOn,
            confirmedBy: null,
            confirmedAt: null,
            ...stamp(req, 'update'),
          })
          .where(eq(yearRollover.id, existing.id));
      } else {
        await tx.insert(yearRollover).values({
          schoolId: authOf(req).schoolId,
          fromYearId: from.id,
          toYearId: to.id,
          plan,
          startsOn: to.startsOn,
          ...stamp(req, 'create'),
        });
      }
      await audit(tx, req, 'update', 'year_rollover', from.id, {
        toYearId: to.id,
        repeat: input.repeat.length,
        leave: input.leave.length,
      });
      return overview(tx, req);
    });
  });

  /** Confirm the plan: it runs now if the new year has begun, otherwise on its first day. */
  app.post('/rollover/confirm', admin, async (req) => {
    return inSchool(app, req, async (tx) => {
      const from = await currentYear(tx);
      const r = await liveRollover(tx, from.id);
      if (!r) throw badRequest('Save the plan first.');
      if (r.status === 'started') throw badRequest('This rollover has already run.');
      await tx
        .update(yearRollover)
        .set({
          status: 'scheduled',
          confirmedBy: authOf(req).userId,
          confirmedAt: new Date(),
          ...stamp(req, 'update'),
        })
        .where(eq(yearRollover.id, r.id));
      const runNow = r.startsOn <= todayIst();
      if (runNow) {
        const [fresh] = await tx.select().from(yearRollover).where(eq(yearRollover.id, r.id));
        const result = await performRollover(tx, fresh!, authOf(req).userId);
        await audit(tx, req, 'approve', 'year_rollover', r.id, {
          moved: result.createdEnrolmentIds.length,
          left: result.leftStudentIds.length,
          joined: result.activatedEnrolmentIds.length,
        });
      } else {
        await audit(tx, req, 'approve', 'year_rollover', r.id, { scheduledFor: r.startsOn });
      }
      return overview(tx, req);
    });
  });

  /** Copy this year's sections (names and capacity, not teachers) into the next year. */
  app.post('/rollover/copy-sections', admin, async (req) => {
    const { toYearId } = z.object({ toYearId: z.uuid() }).parse(req.body);
    return inSchool(app, req, async (tx) => {
      const from = await currentYear(tx);
      const [to] = await tx.select().from(academicYear).where(eq(academicYear.id, toYearId));
      if (!to || to.startsOn <= from.startsOn)
        throw badRequest('Choose a year after the current one.');
      const rows = await tx
        .select({ classId: section.classId, name: section.name, capacity: section.capacity })
        .from(section)
        .innerJoin(schoolClass, eq(schoolClass.id, section.classId))
        .where(and(eq(section.academicYearId, from.id), eq(schoolClass.status, 'active')));
      const copied = rows.length
        ? await tx
            .insert(section)
            .values(
              rows.map((r) => ({
                ...r,
                schoolId: authOf(req).schoolId,
                academicYearId: to.id,
                ...stamp(req, 'create'),
              })),
            )
            .onConflictDoNothing()
            .returning({ id: section.id })
        : [];
      await audit(tx, req, 'create', 'section', to.id, { copiedFrom: from.id, n: copied.length });
      return { copied: copied.length, overview: await overview(tx, req, to.id) };
    });
  });

  app.post('/rollover/undo', admin, async (req) => {
    return inSchool(app, req, async (tx) => {
      const [r] = await tx
        .select()
        .from(yearRollover)
        .where(eq(yearRollover.status, 'started'))
        .orderBy(sql`${yearRollover.startedAt} desc`)
        .limit(1);
      if (!r) throw badRequest('There is no rollover to undo.');
      if (!r.undoUntil || r.undoUntil <= new Date()) {
        throw new AppError(409, 'too_late', 'A rollover can only be undone within 7 days.');
      }
      try {
        await undoRollover(tx, r, authOf(req).userId);
      } catch (err) {
        if (err instanceof UndoBlockedError) {
          throw new AppError(
            409,
            'fees_paid',
            `Fees have already been paid or reduced on ${err.dues} of the new year's dues, so the move cannot be undone.`,
          );
        }
        throw err;
      }
      await audit(tx, req, 'cancel', 'year_rollover', r.id);
      return overview(tx, req);
    });
  });
}
