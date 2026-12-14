import type { FastifyInstance, FastifyRequest } from 'fastify';
import { auditLog, withSchool, type Tx } from '@attloc/db';
import { authOf } from './auth.js';

/** Run work as the caller's school; row-level security limits every query to it. */
export function inSchool<T>(
  app: FastifyInstance,
  req: FastifyRequest,
  work: (tx: Tx) => Promise<T>,
): Promise<T> {
  const auth = authOf(req);
  return withSchool(app.db, { schoolId: auth.schoolId, userId: auth.userId }, work);
}

type AuditAction = (typeof auditLog.$inferInsert)['action'];

/** Record who changed what (FR-ACC-08), in the same transaction as the change. */
export async function audit(
  tx: Tx,
  req: FastifyRequest,
  action: AuditAction,
  entity: string,
  entityId: string,
  changes?: unknown,
): Promise<void> {
  const auth = authOf(req);
  await tx.insert(auditLog).values({
    schoolId: auth.schoolId,
    actorUserId: auth.userId,
    action,
    entity,
    entityId,
    changes: changes ?? null,
    ip: req.ip,
    userAgent: req.headers['user-agent'] ?? null,
  });
}

/** Columns every insert and update carries. */
export function stamp(req: FastifyRequest, kind: 'create' | 'update') {
  const { userId } = authOf(req);
  return kind === 'create' ? { createdBy: userId, updatedBy: userId } : { updatedBy: userId };
}
