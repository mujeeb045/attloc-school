import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { withSchool, type Db, type Tx } from './client.js';
import { auditLog } from './schema/audit.js';
import { academicYear, section } from './schema/setup.js';
import { enrolment, student } from './schema/students.js';
import { yearRollover, type RolloverResult } from './schema/rollover.js';
import { studentDue } from './schema/fees.js';
import { cancelUnpaidDues, createDuesForStudent } from './fees.js';

/** Today in India, "YYYY-MM-DD". */
const todayIst = (now = new Date()) =>
  new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);

/*
 * Running and undoing a year rollover (FR-SET-06). Shared by the API ("start now", undo) and
 * the worker (runs scheduled rollovers on the new year's first day). Call inside withSchool.
 */

type Rollover = typeof yearRollover.$inferSelect;

const UNDO_DAYS = 7;

export async function performRollover(
  tx: Tx,
  rollover: Rollover,
  actorUserId: string,
  now = new Date(),
): Promise<RolloverResult> {
  if (rollover.status !== 'draft' && rollover.status !== 'scheduled') {
    throw new Error(`Rollover ${rollover.id} is ${rollover.status}`);
  }
  const { plan } = rollover;
  const [from] = await tx
    .select()
    .from(academicYear)
    .where(eq(academicYear.id, rollover.fromYearId));
  const [to] = await tx.select().from(academicYear).where(eq(academicYear.id, rollover.toYearId));
  if (!from || !to) throw new Error('Rollover years not found');

  const oldSections = new Map(
    (
      await tx
        .select({ id: section.id, name: section.name })
        .from(section)
        .where(eq(section.academicYearId, from.id))
    ).map((s) => [s.id, s.name.toLowerCase()]),
  );
  const newSections = new Map(
    (
      await tx
        .select({ id: section.id, classId: section.classId, name: section.name })
        .from(section)
        .where(eq(section.academicYearId, to.id))
    ).map((s) => [`${s.classId}|${s.name.toLowerCase()}`, s.id]),
  );

  const result: RolloverResult = {
    createdEnrolmentIds: [],
    closedEnrolmentIds: [],
    activatedEnrolmentIds: [],
    leftStudentIds: [],
    createdDueIds: [],
  };
  const today = todayIst(now);
  const addDues = async (studentId: string, classId: string) => {
    const ids = await createDuesForStudent(tx, {
      schoolId: rollover.schoolId,
      studentId,
      academicYearId: to.id,
      classId,
      joining: false,
      actorUserId,
      today,
    });
    result.createdDueIds!.push(...ids);
  };
  const stamp = { updatedBy: actorUserId };
  const repeat = new Set(plan.repeat);
  const leave = new Set(plan.leave);

  const current = await tx
    .select()
    .from(enrolment)
    .where(and(eq(enrolment.academicYearId, from.id), eq(enrolment.status, 'active')));
  for (const e of current) {
    const target = repeat.has(e.studentId) ? e.classId : plan.classMap[e.classId];
    if (target === undefined && !leave.has(e.studentId)) continue; // class not in the plan
    if (leave.has(e.studentId) || target === null) {
      await tx
        .update(enrolment)
        .set({ status: 'left', toDate: from.endsOn, ...stamp })
        .where(eq(enrolment.id, e.id));
      await tx
        .update(student)
        .set({
          status: 'left',
          leftOn: from.endsOn,
          leftReason: leave.has(e.studentId)
            ? 'Left at the end of the year'
            : 'Completed the final class',
          ...stamp,
        })
        .where(eq(student.id, e.studentId));
      result.closedEnrolmentIds.push(e.id);
      result.leftStudentIds.push(e.studentId);
      continue;
    }
    const oldName = e.sectionId ? oldSections.get(e.sectionId) : undefined;
    const sectionId = oldName ? (newSections.get(`${target}|${oldName}`) ?? null) : null;
    await tx
      .update(enrolment)
      .set({ status: 'promoted', toDate: from.endsOn, ...stamp })
      .where(eq(enrolment.id, e.id));
    const [made] = await tx
      .insert(enrolment)
      .values({
        schoolId: rollover.schoolId,
        studentId: e.studentId,
        academicYearId: to.id,
        classId: target!,
        sectionId,
        fromDate: to.startsOn,
        status: 'active',
        createdBy: actorUserId,
        ...stamp,
      })
      .returning({ id: enrolment.id });
    result.closedEnrolmentIds.push(e.id);
    result.createdEnrolmentIds.push(made!.id);
    await addDues(e.studentId, target!);
  }

  // Children admitted earlier for this year start now.
  const joining = await tx
    .update(enrolment)
    .set({ status: 'active', ...stamp })
    .where(and(eq(enrolment.academicYearId, to.id), eq(enrolment.status, 'joining')))
    .returning({ id: enrolment.id, studentId: enrolment.studentId, classId: enrolment.classId });
  result.activatedEnrolmentIds = joining.map((j) => j.id);
  for (const j of joining) await addDues(j.studentId, j.classId);

  // The old year closes first: only one year may be current.
  await tx
    .update(academicYear)
    .set({ isCurrent: false, status: 'closed', ...stamp })
    .where(eq(academicYear.id, from.id));
  await tx
    .update(academicYear)
    .set({ isCurrent: true, status: 'current', ...stamp })
    .where(eq(academicYear.id, to.id));

  await tx
    .update(yearRollover)
    .set({
      status: 'started',
      startedAt: now,
      undoUntil: new Date(now.getTime() + UNDO_DAYS * 86_400_000),
      result,
      ...stamp,
    })
    .where(eq(yearRollover.id, rollover.id));
  return result;
}

/** Undo refused: fees have already been paid or conceded on the new year's dues. */
export class UndoBlockedError extends Error {
  constructor(public readonly dues: number) {
    super(`${dues} new-year dues already have payments or concessions`);
  }
}

/** Put everything back as it was before the rollover (within the undo window). */
export async function undoRollover(tx: Tx, rollover: Rollover, actorUserId: string): Promise<void> {
  const r = rollover.result;
  if (rollover.status !== 'started' || !r) throw new Error('Only a started rollover can be undone');
  const stamp = { updatedBy: actorUserId };
  if (r.createdDueIds?.length) {
    const [paid] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(studentDue)
      .where(
        and(
          inArray(studentDue.id, r.createdDueIds),
          sql`(${studentDue.paidPaise} > 0 or ${studentDue.concessionPaise} > 0)`,
        ),
      );
    if (paid!.n > 0) throw new UndoBlockedError(paid!.n);
    await cancelUnpaidDues(tx, r.createdDueIds, 'year move undone', actorUserId, todayIst());
  }
  if (r.createdEnrolmentIds.length) {
    await tx.delete(enrolment).where(inArray(enrolment.id, r.createdEnrolmentIds));
  }
  if (r.closedEnrolmentIds.length) {
    await tx
      .update(enrolment)
      .set({ status: 'active', toDate: null, ...stamp })
      .where(inArray(enrolment.id, r.closedEnrolmentIds));
  }
  if (r.activatedEnrolmentIds.length) {
    await tx
      .update(enrolment)
      .set({ status: 'joining', ...stamp })
      .where(inArray(enrolment.id, r.activatedEnrolmentIds));
  }
  if (r.leftStudentIds.length) {
    await tx
      .update(student)
      .set({ status: 'active', leftOn: null, leftReason: null, ...stamp })
      .where(inArray(student.id, r.leftStudentIds));
  }
  await tx
    .update(academicYear)
    .set({ isCurrent: false, status: 'planned', ...stamp })
    .where(eq(academicYear.id, rollover.toYearId));
  await tx
    .update(academicYear)
    .set({ isCurrent: true, status: 'current', ...stamp })
    .where(eq(academicYear.id, rollover.fromYearId));
  await tx
    .update(yearRollover)
    .set({ status: 'undone', ...stamp })
    .where(eq(yearRollover.id, rollover.id));
}

/**
 * Runs confirmed year rollovers whose new year has begun (FR-SET-06). Each school runs in its
 * own transaction, so one failure does not hold up the rest. Returns how many ran.
 */
export async function runDueRollovers(db: Db, log: (msg: string) => void): Promise<number> {
  const due = await db
    .select()
    .from(yearRollover)
    .where(
      and(
        eq(yearRollover.status, 'scheduled'),
        lt(yearRollover.startsOn, sql`(${todayIst()}::date + 1)`),
      ),
    );
  let ran = 0;
  for (const r of due) {
    const actor = r.confirmedBy ?? r.createdBy;
    if (!actor) continue;
    try {
      await withSchool(db, { schoolId: r.schoolId, userId: actor }, async (tx) => {
        const result = await performRollover(tx, r, actor);
        await tx.insert(auditLog).values({
          schoolId: r.schoolId,
          actorUserId: actor,
          action: 'approve',
          entity: 'year_rollover',
          entityId: r.id,
          changes: {
            ranBy: 'scheduled job',
            moved: result.createdEnrolmentIds.length,
            left: result.leftStudentIds.length,
            joined: result.activatedEnrolmentIds.length,
          },
        });
      });
      ran += 1;
    } catch (err) {
      log(`rollover ${r.id} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return ran;
}
