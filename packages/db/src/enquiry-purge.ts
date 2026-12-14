import { inArray, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { auditLog } from './schema/audit.js';
import { enquiry, enquiryChild, enquiryEvent } from './schema/enquiry.js';

/**
 * Retention (CHG-18, security doc section 10): an enquiry that did not lead to an admission is
 * removed 12 months after its last change (delete_after). Admitted enquiries have no
 * delete_after and stay with the student record. Runs as the platform role, across schools,
 * and leaves one audit row per school with only a count (no names or numbers).
 */
export async function purgeOldEnquiries(db: Db, today: string): Promise<number> {
  return db.transaction(async (tx) => {
    const due = sql`
      select e.id, e.school_id from enquiry e
      where e.delete_after is not null and e.delete_after < ${today}::date
        and e.status <> 'admitted'
        and not exists (
          select 1 from enquiry_child c join student s on s.enquiry_child_id = c.id
          where c.enquiry_id = e.id)`;
    const rows = (await tx.execute<{ id: string; school_id: string }>(sql`${due} for update of e`))
      .rows;
    if (rows.length === 0) return 0;
    const ids = rows.map((r) => r.id);
    await tx.delete(enquiryEvent).where(inArray(enquiryEvent.enquiryId, ids));
    await tx.delete(enquiryChild).where(inArray(enquiryChild.enquiryId, ids));
    await tx.delete(enquiry).where(inArray(enquiry.id, ids));
    const perSchool = new Map<string, number>();
    for (const r of rows) perSchool.set(r.school_id, (perSchool.get(r.school_id) ?? 0) + 1);
    for (const [schoolId, n] of perSchool) {
      await tx.insert(auditLog).values({
        schoolId,
        action: 'purge',
        entity: 'enquiry',
        changes: { removed: n, reason: '12 months after last change' },
      });
    }
    return rows.length;
  });
}
