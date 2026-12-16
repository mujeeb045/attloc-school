import { sql } from 'drizzle-orm';
import type { Db, Tx } from './client.js';
import { auditLog } from './schema/audit.js';
import type { FileStore } from './files.js';

/*
 * Erasing personal data (FR-DAT-02, FR-DAT-04, CR-02; data model section 11). Fee records must
 * be kept (NFR-12), so nothing is deleted: a student's and their parents' personal fields are
 * replaced with a placeholder, their files are removed from storage, and the receipts and
 * ledger stay under the admission number. Proof of consent stays too (withdrawn).
 *
 * Not erased here, by design until the lawyer review (DEP-6) sets retention: parent concern
 * threads and leave reasons the parent wrote, and the audit log.
 */

export const ERASED_NAME = 'Erased record';

export interface Erased {
  counts: Record<string, number>;
  /** Storage keys to remove once the transaction has committed. */
  fileKeys: string[];
}

function count(r: { rowCount: number | null }) {
  return r.rowCount ?? 0;
}

/** Erase one student, and each parent record that has no other child left with details. */
export async function eraseStudent(tx: Tx, schoolId: string, studentId: string): Promise<Erased> {
  const counts: Record<string, number> = {};
  const files = (
    await tx.execute<{ id: string; storage_key: string }>(sql`
      select f.id, f.storage_key from file f
      where f.school_id = ${schoolId} and (
        f.id in (select d.file_id from student_document d
                 where d.school_id = ${schoolId} and d.student_id = ${studentId} and d.file_id is not null)
        or f.id = (select s.photo_file_id from student s where s.id = ${studentId} and s.school_id = ${schoolId}))`)
  ).rows;
  if (files.length > 0) {
    await tx.execute(sql`update file set name = null
      where id in (${sql.join(
        files.map((f) => sql`${f.id}`),
        sql`, `,
      )})`);
  }
  counts.files = files.length;
  counts.documents = count(
    await tx.execute(sql`update student_document set file_id = null, updated_at = now()
      where school_id = ${schoolId} and student_id = ${studentId}`),
  );
  // The admission enquiry that led to this student (CHG-18) holds the same details.
  await tx.execute(sql`update enquiry set parent_name = ${ERASED_NAME}, mobile = '-',
      alt_mobile = null, email = null, area = null, notes = null, decision_note = null,
      updated_at = now()
    where school_id = ${schoolId} and id in (
      select c.enquiry_id from enquiry_child c join student s on s.enquiry_child_id = c.id
      where s.id = ${studentId})`);
  await tx.execute(sql`update enquiry_child set name = ${ERASED_NAME}, dob = null,
      current_school = null, updated_at = now()
    where school_id = ${schoolId} and id = (
      select enquiry_child_id from student where id = ${studentId})`);
  counts.student = count(
    await tx.execute(sql`update student set
      first_name = ${ERASED_NAME}, last_name = null, form_no = null, dob = null, gender = null,
      address = null, place_of_birth = null, birth_state = null, nationality = null,
      mother_tongue = null, id_mark_1 = null, id_mark_2 = null, student_mobile = null,
      left_reason = null, photo_file_id = null, enquiry_child_id = null,
      erased_at = now(), updated_at = now()
      where school_id = ${schoolId} and id = ${studentId} and erased_at is null`),
  );
  counts.sensitive = count(
    await tx.execute(sql`update student_sensitive set
      aadhaar_encrypted = null, aadhaar_last4 = null, apaar_id = null, pen = null,
      blood_group = null, religion = null, category = null, previous_school = null,
      previous_school_location = null, previous_class = null, previous_year = null,
      previous_result = null, health_encrypted = null, has_health_notes = false,
      updated_at = now()
      where school_id = ${schoolId} and student_id = ${studentId}`),
  );
  counts.messages = count(
    await tx.execute(sql`update message set title = ${ERASED_NAME}, body = ${ERASED_NAME}
      where school_id = ${schoolId} and student_id = ${studentId}`),
  );
  // What the parent wrote in their requests may name the child; the requests themselves stay.
  await tx.execute(sql`update data_request set details = null, updated_at = now()
    where school_id = ${schoolId} and subject_student_id = ${studentId}`);
  await tx.execute(sql`update student_guardian set receives_messages = false, updated_at = now()
    where school_id = ${schoolId} and student_id = ${studentId}`);
  await tx.execute(sql`update consent_record set withdrawn_at = now(), updated_at = now()
    where school_id = ${schoolId} and student_id = ${studentId} and withdrawn_at is null`);

  // Parents with no other child whose details are still kept.
  const parents = (
    await tx.execute<{ id: string }>(sql`
      select g.id from guardian g
      join student_guardian sg on sg.guardian_id = g.id and sg.student_id = ${studentId}
      where g.school_id = ${schoolId} and g.erased_at is null
        and not exists (
          select 1 from student_guardian o join student s on s.id = o.student_id
          where o.guardian_id = g.id and o.student_id <> ${studentId} and s.erased_at is null)`)
  ).rows.map((r) => r.id);
  counts.parents = 0;
  for (const g of parents) counts.parents += await eraseGuardian(tx, schoolId, g);
  return { counts, fileKeys: files.map((f) => f.storage_key) };
}

async function eraseGuardian(tx: Tx, schoolId: string, guardianId: string): Promise<number> {
  const [g] = (
    await tx.execute<{ user_id: string | null }>(
      sql`select user_id from guardian where id = ${guardianId} and school_id = ${schoolId}`,
    )
  ).rows;
  if (!g) return 0;
  await tx.execute(sql`update message set title = ${ERASED_NAME}, body = ${ERASED_NAME}
    where school_id = ${schoolId} and guardian_id = ${guardianId}`);
  await tx.execute(sql`update app_invite set status = 'opted_out', updated_at = now()
    where school_id = ${schoolId} and guardian_id = ${guardianId} and status in ('held', 'inviting')`);
  if (g.user_id) {
    // The parent's sign-in to this school ends; staff roles of the same person stay.
    await tx.execute(sql`update school_membership set
      status = case when roles = array['parent']::member_role[] then 'deactivated'::membership_status else status end,
      roles = case when roles = array['parent']::member_role[] then roles else array_remove(roles, 'parent') end,
      updated_at = now()
      where school_id = ${schoolId} and user_id = ${g.user_id}`);
  }
  // The mobile must stay unique per school, so it becomes a placeholder too.
  const r = await tx.execute(sql`update guardian set
    name = ${ERASED_NAME}, mobile = 'erased-' || id::text, email = null, qualification = null,
    occupation = null, aadhaar_encrypted = null, aadhaar_last4 = null, user_id = null,
    erased_at = now(), updated_at = now()
    where id = ${guardianId} and school_id = ${schoolId}`);
  return count(r);
}

/**
 * A school's account deletion (FR-DAT-02), after its 7 days to cancel: every student, parent
 * and staff record is erased, every sign-in to the school ends, enquiries are removed, and
 * the school is marked deleted. Attloc's own invoices to the school stay (tax records).
 * Runs as the platform role.
 */
export async function eraseSchool(tx: Tx, schoolId: string): Promise<Erased> {
  const totals: Record<string, number> = {};
  const fileKeys: string[] = [];
  const students = (
    await tx.execute<{ id: string }>(
      sql`select id from student where school_id = ${schoolId} and erased_at is null`,
    )
  ).rows;
  for (const s of students) {
    const e = await eraseStudent(tx, schoolId, s.id);
    for (const [k, v] of Object.entries(e.counts)) totals[k] = (totals[k] ?? 0) + v;
    fileKeys.push(...e.fileKeys);
  }
  // Parents left without any child record, and all remaining files (leave papers, imports).
  const parents = (
    await tx.execute<{ id: string }>(
      sql`select id from guardian where school_id = ${schoolId} and erased_at is null`,
    )
  ).rows;
  for (const g of parents)
    totals.parents = (totals.parents ?? 0) + (await eraseGuardian(tx, schoolId, g.id));
  const rest = (
    await tx.execute<{ storage_key: string }>(
      sql`select storage_key from file where school_id = ${schoolId} and name is not null`,
    )
  ).rows;
  fileKeys.push(...rest.map((f) => f.storage_key));
  await tx.execute(sql`update file set name = null where school_id = ${schoolId}`);
  totals.staff = count(
    await tx.execute(sql`update staff_member set name = ${ERASED_NAME}, mobile = null,
      job_title = null, updated_at = now() where school_id = ${schoolId}`),
  );
  totals.memberships = count(
    await tx.execute(sql`update school_membership set status = 'deactivated', updated_at = now()
      where school_id = ${schoolId} and status <> 'deactivated'`),
  );
  await tx.execute(sql`update message set title = ${ERASED_NAME}, body = ${ERASED_NAME}
    where school_id = ${schoolId}`);
  const enquiries = (
    await tx.execute<{ id: string }>(sql`select id from enquiry where school_id = ${schoolId}`)
  ).rows;
  if (enquiries.length > 0) {
    await tx.execute(sql`delete from enquiry_event where school_id = ${schoolId}`);
    await tx.execute(sql`delete from enquiry_child where school_id = ${schoolId}`);
    await tx.execute(sql`delete from enquiry where school_id = ${schoolId}`);
  }
  totals.enquiries = enquiries.length;
  await tx.execute(
    sql`update school set status = 'deleted', updated_at = now() where id = ${schoolId}`,
  );
  return { counts: totals, fileKeys };
}

/** Remove erased files from storage; a failure is logged, never undoes the erasure. */
export async function removeFiles(store: FileStore, keys: string[], log?: (e: unknown) => void) {
  for (const k of keys) {
    try {
      await store.remove(k);
    } catch (e) {
      log?.(e);
    }
  }
}

/**
 * The nightly run for school deletions whose 7 days to cancel have passed (FR-DAT-02).
 * Each school is erased in its own transaction; files go after it commits.
 */
export async function runDueDeletions(
  db: Db,
  today: string,
  store: FileStore,
  log?: (e: unknown) => void,
): Promise<number> {
  const due = (
    await db.execute<{ id: string; school_id: string }>(sql`
      select id, school_id from data_request
      where kind = 'school_deletion' and status = 'open' and due_on < ${today}::date`)
  ).rows;
  for (const r of due) {
    const erased = await db.transaction(async (tx) => {
      const [still] = (
        await tx.execute<{ id: string }>(sql`select id from data_request
          where id = ${r.id} and status = 'open' for update`)
      ).rows;
      if (!still) return null;
      const e = await eraseSchool(tx, r.school_id);
      await tx.execute(sql`update data_request set status = 'done', completed_at = now(),
        erased_counts = ${JSON.stringify(e.counts)}::jsonb, updated_at = now(),
        response = 'School data erased. Attloc keeps its own invoices to the school.'
        where id = ${r.id}`);
      await tx.insert(auditLog).values({
        schoolId: r.school_id,
        action: 'purge',
        entity: 'school',
        entityId: r.school_id,
        changes: { erased: e.counts, reason: 'account deletion requested by the school' },
      });
      return e;
    });
    if (erased) await removeFiles(store, erased.fileKeys, log);
  }
  return due.length;
}
