import { and, eq, isNull, lt, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { schoolMembership } from './schema/membership.js';
import { concern, concernMessage, concernSetting, message } from './schema/messaging.js';

/*
 * Parent concern timers (FR-NOT-12), run by the worker as the platform role:
 * escalate unanswered concerns to the Admins, and close resolved ones after the wait.
 */

export async function escalateConcerns(db: Db, now: Date): Promise<number> {
  const late = await db
    .select()
    .from(concern)
    .where(
      and(
        eq(concern.status, 'open'),
        isNull(concern.firstReplyAt),
        isNull(concern.escalatedAt),
        lt(concern.replyDueAt, now),
      ),
    );
  for (const c of late) {
    await db.transaction(async (tx) => {
      await tx.update(concern).set({ escalatedAt: now }).where(eq(concern.id, c.id));
      await tx.insert(concernMessage).values({
        schoolId: c.schoolId,
        concernId: c.id,
        authorRole: 'system',
        body: 'No reply in time, so this was sent to the Admins as well.',
      });
      const admins = await tx
        .select({ userId: schoolMembership.userId })
        .from(schoolMembership)
        .where(
          and(
            eq(schoolMembership.schoolId, c.schoolId),
            eq(schoolMembership.status, 'active'),
            sql`'admin' = any(${schoolMembership.roles})`,
          ),
        );
      if (admins.length) {
        await tx.insert(message).values(
          admins.map((a) => ({
            schoolId: c.schoolId,
            userId: a.userId,
            studentId: c.studentId,
            purpose: 'alert' as const,
            title: `Concern not answered: ${c.title}`,
            body: 'A parent concern has had no reply in time. Please look at it.',
            link: `/concerns/${c.id}`,
          })),
        );
      }
    });
  }
  return late.length;
}

export async function closeResolvedConcerns(db: Db, now: Date): Promise<number> {
  const rows = await db
    .select({
      id: concern.id,
      schoolId: concern.schoolId,
      resolvedAt: concern.resolvedAt,
      days: concernSetting.closeAfterResolvedDays,
    })
    .from(concern)
    .leftJoin(concernSetting, eq(concernSetting.schoolId, concern.schoolId))
    .where(eq(concern.status, 'resolved'));
  let n = 0;
  for (const r of rows) {
    const days = r.days ?? 7;
    if (!r.resolvedAt || now.getTime() - r.resolvedAt.getTime() < days * 86_400_000) continue;
    await db.update(concern).set({ status: 'closed', closedAt: now }).where(eq(concern.id, r.id));
    await db.insert(concernMessage).values({
      schoolId: r.schoolId,
      concernId: r.id,
      authorRole: 'system',
      body: `Closed by itself ${days} days after it was resolved.`,
    });
    n += 1;
  }
  return n;
}
