import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { and, asc, eq, schoolMembership, sql, staffMember, userAccount, type Tx } from '@attloc/db';
import { mobileSchema } from '@attloc/shared';
import { ADMIN, authOf, requireRole } from '../../auth.js';
import { audit, inSchool, stamp } from '../../context.js';
import { AppError, badRequest, notFound } from '../../errors.js';
import { idParam, isoDate, name } from '../setup/common.js';

/*
 * Staff list, invitations and deactivation (FR-ACC-05, CHG-06, pre-build review H4).
 * A staff member with roles gets a login: they sign in with an OTP to their mobile the first
 * time. One with no roles is record-only (drivers, ayahs) and never signs in.
 */

const staffRole = z.enum(['admin', 'accountant', 'teacher']);
const roles = z
  .array(staffRole)
  .max(3)
  .refine((r) => new Set(r).size === r.length, 'A role is listed twice')
  .refine((r) => !(r.includes('admin') && r.includes('accountant')), {
    message: 'A person can be Admin or Accountant, not both',
  });

const createStaff = z
  .object({
    name: name(100),
    mobile: mobileSchema.optional(),
    jobTitle: z.string().trim().max(60).optional(),
    dateOfJoining: isoDate.optional(),
    roles: roles.default([]),
    canApproveAdmissions: z.boolean().default(false),
  })
  .refine((v) => v.roles.length === 0 || v.mobile, {
    message: 'A mobile number is needed for anyone who signs in',
    path: ['mobile'],
  })
  .refine((v) => !v.canApproveAdmissions || v.roles.includes('admin'), {
    message: 'Only an Admin can approve admissions',
    path: ['canApproveAdmissions'],
  });

const updateStaff = z
  .object({
    name: name(100),
    jobTitle: z.string().trim().max(60).nullable(),
    dateOfJoining: isoDate.nullable(),
    roles,
    canApproveAdmissions: z.boolean(),
  })
  .partial();

type StaffRole = z.infer<typeof staffRole>;

const listColumns = {
  id: staffMember.id,
  name: staffMember.name,
  mobile: staffMember.mobile,
  jobTitle: staffMember.jobTitle,
  dateOfJoining: staffMember.dateOfJoining,
  status: staffMember.status,
  membershipId: staffMember.membershipId,
  roles: schoolMembership.roles,
  canApproveAdmissions: schoolMembership.canApproveAdmissions,
  loginStatus: schoolMembership.status,
};

async function findStaff(tx: Tx, id: string) {
  const [row] = await tx
    .select(listColumns)
    .from(staffMember)
    .leftJoin(schoolMembership, eq(schoolMembership.id, staffMember.membershipId))
    .where(eq(staffMember.id, id));
  if (!row) throw notFound('Staff member');
  return row;
}

/** Keep any parent role a person already has; replace their staff roles. */
function mergeRoles(existing: string[], staff: StaffRole[]) {
  const keepParent = existing.includes('parent') ? (['parent'] as const) : [];
  return [...staff, ...keepParent] as ('admin' | 'accountant' | 'teacher' | 'parent')[];
}

/** A school must always keep at least one active Admin who can sign in. */
async function assertAnotherAdmin(tx: Tx, exceptMembershipId: string) {
  const [{ count }] = (await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(schoolMembership)
    .where(
      and(
        sql`'admin' = any(${schoolMembership.roles})`,
        sql`${schoolMembership.status} <> 'deactivated'`,
        sql`${schoolMembership.id} <> ${exceptMembershipId}`,
      ),
    )) as [{ count: number }];
  if (count === 0) {
    throw new AppError(
      409,
      'last_admin',
      'The school needs at least one other active Admin first.',
    );
  }
}

export async function staffRoutes(app: FastifyInstance): Promise<void> {
  /** The login for a mobile, created if new. Logins are platform rows, so this uses that role. */
  async function loginFor(mobile: string, displayName: string, req: FastifyRequest) {
    const [existing] = await app.platformDb
      .select({ id: userAccount.id, status: userAccount.status })
      .from(userAccount)
      .where(eq(userAccount.mobile, mobile));
    if (existing) {
      if (existing.status === 'disabled')
        throw badRequest('This mobile number is blocked from Attloc.');
      return existing.id;
    }
    const [created] = await app.platformDb
      .insert(userAccount)
      .values({ mobile, displayName, createdBy: authOf(req).userId })
      .onConflictDoNothing()
      .returning({ id: userAccount.id });
    if (created) return created.id;
    const [raced] = await app.platformDb
      .select({ id: userAccount.id })
      .from(userAccount)
      .where(eq(userAccount.mobile, mobile));
    return raced!.id;
  }

  app.get('/staff', { preHandler: requireRole(['admin', 'accountant']) }, async (req) =>
    inSchool(app, req, (tx) =>
      tx
        .select(listColumns)
        .from(staffMember)
        .leftJoin(schoolMembership, eq(schoolMembership.id, staffMember.membershipId))
        .orderBy(asc(staffMember.status), asc(staffMember.name)),
    ),
  );

  /** Teachers who can be picked as class or subject teachers (setup screens). */
  app.get('/staff/teachers', { preHandler: requireRole(ADMIN) }, async (req) =>
    inSchool(app, req, (tx) =>
      tx
        .select({ membershipId: schoolMembership.id, name: staffMember.name })
        .from(staffMember)
        .innerJoin(schoolMembership, eq(schoolMembership.id, staffMember.membershipId))
        .where(
          and(
            eq(staffMember.status, 'active'),
            sql`'teacher' = any(${schoolMembership.roles})`,
            sql`${schoolMembership.status} <> 'deactivated'`,
          ),
        )
        .orderBy(asc(staffMember.name)),
    ),
  );

  app.post('/staff', { preHandler: requireRole(ADMIN) }, async (req, reply) => {
    const input = createStaff.parse(req.body);
    const userId = input.roles.length > 0 ? await loginFor(input.mobile!, input.name, req) : null;

    const row = await inSchool(app, req, async (tx) => {
      let membershipId: string | null = null;
      if (userId) {
        const [existing] = await tx
          .select()
          .from(schoolMembership)
          .where(eq(schoolMembership.userId, userId));
        if (existing) {
          const [taken] = await tx
            .select({ id: staffMember.id })
            .from(staffMember)
            .where(
              and(eq(staffMember.membershipId, existing.id), eq(staffMember.status, 'active')),
            );
          if (taken) throw new AppError(409, 'exists', 'This person is already on the staff list.');
          await tx
            .update(schoolMembership)
            .set({
              roles: mergeRoles(existing.roles, input.roles),
              canApproveAdmissions: input.canApproveAdmissions,
              status: existing.status === 'deactivated' ? 'invited' : existing.status,
              ...stamp(req, 'update'),
            })
            .where(eq(schoolMembership.id, existing.id));
          membershipId = existing.id;
        } else {
          const [m] = await tx
            .insert(schoolMembership)
            .values({
              schoolId: authOf(req).schoolId,
              userId,
              roles: input.roles,
              canApproveAdmissions: input.canApproveAdmissions,
              status: 'invited',
              invitedBy: authOf(req).userId,
              ...stamp(req, 'create'),
            })
            .returning({ id: schoolMembership.id });
          membershipId = m!.id;
        }
      }
      const [created] = await tx
        .insert(staffMember)
        .values({
          schoolId: authOf(req).schoolId,
          userId,
          membershipId,
          name: input.name,
          mobile: input.mobile ?? null,
          jobTitle: input.jobTitle ?? null,
          dateOfJoining: input.dateOfJoining ?? null,
          ...stamp(req, 'create'),
        })
        .returning({ id: staffMember.id });
      await audit(tx, req, 'create', 'staff_member', created!.id, {
        name: input.name,
        roles: input.roles,
        jobTitle: input.jobTitle,
      });
      return findStaff(tx, created!.id);
    });
    return reply.code(201).send(row);
  });

  app.patch('/staff/:id', { preHandler: requireRole(ADMIN) }, async (req) => {
    const { id } = idParam.parse(req.params);
    const changes = updateStaff.parse(req.body);
    return inSchool(app, req, async (tx) => {
      const current = await findStaff(tx, id);
      const { roles: newRoles, canApproveAdmissions, ...fields } = changes;
      if (Object.keys(fields).length > 0) {
        await tx
          .update(staffMember)
          .set({ ...fields, ...stamp(req, 'update') })
          .where(eq(staffMember.id, id));
      }
      if (newRoles !== undefined || canApproveAdmissions !== undefined) {
        if (!current.membershipId) {
          throw badRequest('Record-only staff have no login. Add them again with a mobile number.');
        }
        const nextRoles = newRoles ?? (current.roles!.filter((r) => r !== 'parent') as StaffRole[]);
        if (nextRoles.length === 0)
          throw badRequest('Choose at least one role, or deactivate them.');
        const approves =
          (canApproveAdmissions ?? current.canApproveAdmissions!) && nextRoles.includes('admin');
        if (canApproveAdmissions && !nextRoles.includes('admin')) {
          throw badRequest('Only an Admin can approve admissions.');
        }
        if (current.roles!.includes('admin') && !nextRoles.includes('admin')) {
          await assertAnotherAdmin(tx, current.membershipId);
        }
        await tx
          .update(schoolMembership)
          .set({
            roles: mergeRoles(current.roles!, nextRoles),
            canApproveAdmissions: approves,
            ...stamp(req, 'update'),
          })
          .where(eq(schoolMembership.id, current.membershipId));
      }
      await audit(tx, req, 'update', 'staff_member', id, changes);
      return findStaff(tx, id);
    });
  });

  app.post('/staff/:id/deactivate', { preHandler: requireRole(ADMIN) }, async (req) => {
    const { id } = idParam.parse(req.params);
    return inSchool(app, req, async (tx) => {
      const current = await findStaff(tx, id);
      if (current.membershipId === authOf(req).membershipId) {
        throw badRequest('You cannot deactivate yourself.');
      }
      if (current.membershipId) {
        if (current.roles!.includes('admin')) await assertAnotherAdmin(tx, current.membershipId);
        // A staff member who is also a parent here keeps their parent access.
        const parentOnly = current.roles!.includes('parent');
        await tx
          .update(schoolMembership)
          .set(
            parentOnly
              ? { roles: ['parent'], canApproveAdmissions: false, ...stamp(req, 'update') }
              : { status: 'deactivated', canApproveAdmissions: false, ...stamp(req, 'update') },
          )
          .where(eq(schoolMembership.id, current.membershipId));
      }
      await tx
        .update(staffMember)
        .set({ status: 'deactivated', ...stamp(req, 'update') })
        .where(eq(staffMember.id, id));
      await audit(tx, req, 'update', 'staff_member', id, { status: 'deactivated' });
      return findStaff(tx, id);
    });
  });
}
