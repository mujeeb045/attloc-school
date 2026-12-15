import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  and,
  asc,
  consentRecord,
  desc,
  eq,
  guardian,
  inArray,
  isNull,
  privacyNotice,
  student,
  studentGuardian,
  type Tx,
} from '@attloc/db';
import { authOf, requireRole, type Auth } from '../../auth.js';
import { audit, inSchool, stamp } from '../../context.js';
import { AppError, badRequest } from '../../errors.js';

/*
 * Parental consent (CR-01, CR-02, CR-06). A parent agrees to the latest privacy notice for
 * each of their children before the parent screens open; a new notice version or a newly
 * linked child asks again. WhatsApp and SMS are optional and can be turned off any time.
 * Rows are never deleted: withdrawing sets withdrawn_at.
 */

const PARENT = { preHandler: requireRole(['parent']) };
const OPTIONAL = ['whatsapp', 'sms'] as const;

export async function latestNotice(tx: Tx) {
  const [n] = await tx
    .select()
    .from(privacyNotice)
    .orderBy(desc(privacyNotice.publishedAt))
    .limit(1);
  return n ?? null;
}

/** Each (guardian record, child) pair of this login, for active children. */
async function myLinks(tx: Tx, auth: Auth) {
  return tx
    .select({
      guardianId: guardian.id,
      studentId: student.id,
      firstName: student.firstName,
      lastName: student.lastName,
    })
    .from(studentGuardian)
    .innerJoin(guardian, eq(guardian.id, studentGuardian.guardianId))
    .innerJoin(student, eq(student.id, studentGuardian.studentId))
    .where(and(eq(guardian.userId, auth.userId), eq(student.status, 'active')))
    .orderBy(asc(student.firstName));
}

async function activeRecords(tx: Tx, guardianIds: string[]) {
  if (guardianIds.length === 0) return [];
  return tx
    .select()
    .from(consentRecord)
    .where(and(inArray(consentRecord.guardianId, guardianIds), isNull(consentRecord.withdrawnAt)));
}

/** The children this login has not yet agreed for under the latest notice. */
export async function consentState(tx: Tx, auth: Auth) {
  const notice = await latestNotice(tx);
  const links = await myLinks(tx, auth);
  const records = await activeRecords(tx, [...new Set(links.map((l) => l.guardianId))]);
  const has = (l: (typeof links)[number], purpose: string, version?: string) =>
    records.some(
      (r) =>
        r.guardianId === l.guardianId &&
        r.studentId === l.studentId &&
        r.purpose === purpose &&
        (!version || r.noticeVersion === version),
    );
  const children = links.map((l) => ({
    studentId: l.studentId,
    name: [l.firstName, l.lastName].filter(Boolean).join(' '),
    agreed: notice ? has(l, 'core_processing', notice.version) : true,
  }));
  return {
    notice,
    links,
    records,
    needed: children.some((c) => !c.agreed),
    children,
    // An optional use is on when it is on for every child (new children default to on).
    whatsapp: links.length > 0 && links.every((l) => has(l, 'whatsapp')),
    sms: links.length > 0 && links.every((l) => has(l, 'sms')),
  };
}

/** Parent data routes call this: no data until the parent has agreed. */
export async function assertConsent(tx: Tx, auth: Auth) {
  if ((await consentState(tx, auth)).needed) {
    throw new AppError(403, 'consent_needed', 'Please read and agree to the privacy notice first.');
  }
}

export function registerConsent(app: FastifyInstance) {
  app.get('/parent/consent', PARENT, async (req) => {
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const s = await consentState(tx, auth);
      return {
        notice: s.notice && {
          version: s.notice.version,
          title: s.notice.title,
          body: s.notice.body,
        },
        needed: s.needed,
        children: s.children,
        whatsapp: s.whatsapp,
        sms: s.sms,
      };
    });
  });

  /** Agree to the notice for every child, and choose the optional uses. */
  app.post('/parent/consent', PARENT, async (req) => {
    const input = z
      .object({ noticeVersion: z.string().max(40), whatsapp: z.boolean(), sms: z.boolean() })
      .parse(req.body);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const s = await consentState(tx, auth);
      if (!s.notice || s.notice.version !== input.noticeVersion) {
        throw badRequest('The privacy notice has changed. Please read it again.');
      }
      if (s.links.length === 0) throw badRequest('No children are linked to your number.');
      const rows = s.links.flatMap((l) =>
        (['core_processing', ...OPTIONAL.filter((p) => input[p])] as const).map((purpose) => ({
          schoolId: auth.schoolId,
          guardianId: l.guardianId,
          studentId: l.studentId,
          userId: auth.userId,
          noticeVersion: s.notice!.version,
          purpose,
          method: 'in_app' as const,
          ...stamp(req, 'create'),
        })),
      );
      await tx.insert(consentRecord).values(rows).onConflictDoNothing();
      await setOptional(tx, req, s, input);
      await audit(tx, req, 'create', 'consent_record', s.links[0]!.guardianId, {
        noticeVersion: s.notice.version,
        children: s.links.length,
        whatsapp: input.whatsapp,
        sms: input.sms,
      });
      return { agreed: true };
    });
  });

  /** Privacy settings: turn WhatsApp or SMS on or off for all my children. */
  app.put('/parent/consent/choices', PARENT, async (req) => {
    const input = z.object({ whatsapp: z.boolean(), sms: z.boolean() }).parse(req.body);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const s = await consentState(tx, auth);
      if (s.needed || !s.notice) throw badRequest('Please agree to the privacy notice first.');
      await tx
        .insert(consentRecord)
        .values(
          s.links.flatMap((l) =>
            OPTIONAL.filter((p) => input[p]).map((purpose) => ({
              schoolId: auth.schoolId,
              guardianId: l.guardianId,
              studentId: l.studentId,
              userId: auth.userId,
              noticeVersion: s.notice!.version,
              purpose,
              method: 'in_app' as const,
              ...stamp(req, 'create'),
            })),
          ),
        )
        .onConflictDoNothing();
      await setOptional(tx, req, s, input);
      await audit(tx, req, 'update', 'consent_record', s.links[0]!.guardianId, input);
      return { whatsapp: input.whatsapp, sms: input.sms };
    });
  });
}

/** Withdraw the optional uses turned off; a withdrawn row that is turned on again is re-given. */
async function setOptional(
  tx: Tx,
  req: Parameters<typeof stamp>[0],
  s: Awaited<ReturnType<typeof consentState>>,
  input: { whatsapp: boolean; sms: boolean },
) {
  const guardianIds = [...new Set(s.links.map((l) => l.guardianId))];
  for (const purpose of OPTIONAL) {
    if (input[purpose]) {
      // Turned on again under the same notice version: clear the earlier withdrawal.
      await tx
        .update(consentRecord)
        .set({ withdrawnAt: null, ...stamp(req, 'update') })
        .where(
          and(
            inArray(consentRecord.guardianId, guardianIds),
            eq(consentRecord.purpose, purpose),
            eq(consentRecord.noticeVersion, s.notice!.version),
          ),
        );
    } else {
      await tx
        .update(consentRecord)
        .set({ withdrawnAt: new Date(), ...stamp(req, 'update') })
        .where(
          and(
            inArray(consentRecord.guardianId, guardianIds),
            eq(consentRecord.purpose, purpose),
            isNull(consentRecord.withdrawnAt),
          ),
        );
    }
  }
}
