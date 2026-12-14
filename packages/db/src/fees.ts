import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { Tx } from './client.js';
import {
  feeHead,
  feeStructure,
  feeStructureItem,
  ledgerEntry,
  studentDue,
  studentFeeOption,
} from './schema/fees.js';
import { academicYear } from './schema/setup.js';
import { student } from './schema/students.js';

/*
 * Money rules shared by the API and background jobs (WBS 1.4.4). Every change to what a
 * student owes goes through postLedger in the same transaction as the change itself.
 */

export type LedgerInput = Omit<typeof ledgerEntry.$inferInsert, 'id' | 'postedAt'>;

export async function postLedger(tx: Tx, entry: LedgerInput): Promise<string> {
  const [row] = await tx.insert(ledgerEntry).values(entry).returning({ id: ledgerEntry.id });
  return row!.id;
}

/** Outstanding on one due: amount plus late fee, less what is paid or conceded. */
export const outstandingSql = sql<number>`(${studentDue.amountPaise} + ${studentDue.lateFeePaise} - ${studentDue.paidPaise} - ${studentDue.concessionPaise})`;

export function dueStatusFor(d: {
  amountPaise: number;
  lateFeePaise: number;
  paidPaise: number;
  concessionPaise: number;
}): 'open' | 'part_paid' | 'paid' {
  const owed = d.amountPaise + d.lateFeePaise - d.concessionPaise;
  if (d.paidPaise >= owed) return 'paid';
  return d.paidPaise > 0 ? 'part_paid' : 'open';
}

export interface DuesFor {
  schoolId: string;
  studentId: string;
  academicYearId: string;
  classId: string;
  /** A child admitted for a year that has not started gets only one-time admission dues. */
  joining: boolean;
  actorUserId: string | null;
  today: string;
}

/**
 * Create the dues a student owes from their class's published fee structure for the year,
 * once each (a structure instalment never becomes two dues for one student). Returns the
 * ids of the dues created, so a year rollover can take them back on undo.
 */
export async function createDuesForStudent(tx: Tx, f: DuesFor): Promise<string[]> {
  const [structure] = await tx
    .select({ id: feeStructure.id })
    .from(feeStructure)
    .where(
      and(
        eq(feeStructure.academicYearId, f.academicYearId),
        eq(feeStructure.classId, f.classId),
        eq(feeStructure.status, 'published'),
      ),
    );
  if (!structure) return [];
  const [year] = await tx.select().from(academicYear).where(eq(academicYear.id, f.academicYearId));
  const [kid] = await tx
    .select({ admittedOn: student.admittedOn })
    .from(student)
    .where(eq(student.id, f.studentId));
  if (!year || !kid) return [];
  // A new admission is a child admitted during (or for) this year.
  const isNew =
    f.joining ||
    (!!kid.admittedOn && kid.admittedOn >= year.startsOn && kid.admittedOn <= year.endsOn);

  const items = await tx
    .select({
      id: feeStructureItem.id,
      feeHeadId: feeStructureItem.feeHeadId,
      headName: feeHead.name,
      frequency: feeStructureItem.frequency,
      appliesTo: feeStructureItem.appliesTo,
      label: feeStructureItem.instalmentLabel,
      dueOn: feeStructureItem.dueOn,
      amountPaise: feeStructureItem.amountPaise,
    })
    .from(feeStructureItem)
    .innerJoin(feeHead, eq(feeHead.id, feeStructureItem.feeHeadId))
    .where(eq(feeStructureItem.feeStructureId, structure.id))
    .orderBy(asc(feeStructureItem.dueOn));

  const options = await tx
    .select()
    .from(studentFeeOption)
    .where(
      and(
        eq(studentFeeOption.studentId, f.studentId),
        eq(studentFeeOption.academicYearId, f.academicYearId),
      ),
    );
  const optedIn = (headId: string, on: string) =>
    options.some(
      (o) => o.feeHeadId === headId && o.fromDate <= on && (!o.toDate || o.toDate >= on),
    );

  const wanted = items.filter((i) => {
    if (i.amountPaise === 0) return false;
    if (f.joining) return i.frequency === 'one_time' && i.appliesTo === 'new_admissions';
    if (i.appliesTo === 'new_admissions') return isNew;
    if (i.appliesTo === 'opted_in') return optedIn(i.feeHeadId, i.dueOn);
    return true;
  });
  if (wanted.length === 0) return [];

  const created = await tx
    .insert(studentDue)
    .values(
      wanted.map((i) => ({
        schoolId: f.schoolId,
        studentId: f.studentId,
        academicYearId: f.academicYearId,
        feeStructureItemId: i.id,
        feeHeadId: i.feeHeadId,
        label: i.label ? `${i.headName} – ${i.label}` : i.headName,
        dueOn: i.dueOn,
        amountPaise: i.amountPaise,
        createdBy: f.actorUserId,
        updatedBy: f.actorUserId,
      })),
    )
    .onConflictDoNothing()
    .returning();
  for (const d of created) {
    await postLedger(tx, {
      schoolId: f.schoolId,
      studentId: f.studentId,
      academicYearId: f.academicYearId,
      entryType: 'due',
      debitPaise: d.amountPaise,
      sourceTable: 'student_due',
      sourceId: d.id,
      narration: d.label,
      postedOn: f.today,
      postedBy: f.actorUserId,
    });
  }
  return created.map((d) => d.id);
}

/**
 * Cancel dues that nobody has paid or conceded yet (an unpublished structure, an undone
 * rollover). Each gets a reversing ledger entry. Returns how many could not be cancelled
 * because money is already against them.
 */
export async function cancelUnpaidDues(
  tx: Tx,
  dueIds: string[],
  reason: string,
  actorUserId: string | null,
  today: string,
): Promise<{ cancelled: number; blocked: number }> {
  if (dueIds.length === 0) return { cancelled: 0, blocked: 0 };
  const dues = await tx
    .select()
    .from(studentDue)
    .where(and(inArray(studentDue.id, dueIds), sql`${studentDue.status} <> 'cancelled'`));
  let cancelled = 0;
  let blocked = 0;
  for (const d of dues) {
    if (d.paidPaise > 0 || d.concessionPaise > 0) {
      blocked += 1;
      continue;
    }
    await tx
      .update(studentDue)
      .set({ status: 'cancelled', feeStructureItemId: null, updatedBy: actorUserId })
      .where(eq(studentDue.id, d.id));
    await postLedger(tx, {
      schoolId: d.schoolId,
      studentId: d.studentId,
      academicYearId: d.academicYearId,
      entryType: 'due_cancel',
      creditPaise: d.amountPaise + d.lateFeePaise,
      sourceTable: 'student_due',
      sourceId: d.id,
      narration: `${d.label} cancelled: ${reason}`,
      postedOn: today,
      postedBy: actorUserId,
    });
    cancelled += 1;
  }
  return { cancelled, blocked };
}

/** Open dues for a student, oldest first, which is the order payments fill them. */
export function openDues(tx: Tx, studentId: string) {
  return tx
    .select()
    .from(studentDue)
    .where(
      and(eq(studentDue.studentId, studentId), inArray(studentDue.status, ['open', 'part_paid'])),
    )
    .orderBy(asc(studentDue.dueOn), asc(studentDue.createdAt));
}
