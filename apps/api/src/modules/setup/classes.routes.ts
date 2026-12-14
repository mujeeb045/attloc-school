import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { and, asc, eq, schoolClass, schoolMembership, section, sql, type Tx } from '@attloc/db';
import { ADMIN, requireRole, STAFF } from '../../auth.js';
import { audit, inSchool, stamp } from '../../context.js';
import { badRequest, notFound } from '../../errors.js';
import { idParam, name } from './common.js';

/** The usual Indian school ladder, offered on the setup screen (FR-SET-03). */
export const STANDARD_CLASSES = [
  'Nursery',
  'LKG',
  'UKG',
  ...Array.from({ length: 12 }, (_, i) => String(i + 1)),
] as const;

const createClasses = z.object({
  names: z.array(name(30)).min(1).max(30),
});

const updateClass = z
  .object({
    name: name(30),
    sortOrder: z.number().int().min(0).max(1000),
    status: z.enum(['active', 'archived']),
  })
  .partial();

const createSection = z.object({
  academicYearId: z.uuid(),
  classId: z.uuid(),
  name: name(20),
  classTeacherMembershipId: z.uuid().nullable().optional(),
  capacity: z.number().int().min(1).max(500).nullable().optional(),
});

const updateSection = z
  .object({
    name: name(20),
    classTeacherMembershipId: z.uuid().nullable(),
    capacity: z.number().int().min(1).max(500).nullable(),
  })
  .partial();

const listSections = z.object({ academicYearId: z.uuid().optional() });

/** A class teacher must be an active teacher of this school (FR-SET-04). */
export async function assertTeacher(tx: Tx, membershipId: string | null | undefined) {
  if (!membershipId) return;
  const [m] = await tx
    .select({ roles: schoolMembership.roles, status: schoolMembership.status })
    .from(schoolMembership)
    .where(eq(schoolMembership.id, membershipId));
  if (!m || m.status === 'deactivated' || !m.roles.includes('teacher')) {
    throw badRequest('Choose an active teacher of this school.');
  }
}

export async function classRoutes(app: FastifyInstance): Promise<void> {
  app.get('/classes', { preHandler: requireRole(STAFF) }, async (req) =>
    inSchool(app, req, (tx) =>
      tx.select().from(schoolClass).orderBy(asc(schoolClass.sortOrder), asc(schoolClass.name)),
    ),
  );

  /** Add one or more classes, in the order given, after any the school already has. */
  app.post('/classes', { preHandler: requireRole(ADMIN) }, async (req, reply) => {
    const { names } = createClasses.parse(req.body);
    if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) {
      throw badRequest('The same class name is listed twice.');
    }
    const rows = await inSchool(app, req, async (tx) => {
      const [{ maxOrder }] = (await tx
        .select({ maxOrder: sql<number>`coalesce(max(${schoolClass.sortOrder}), 0)::int` })
        .from(schoolClass)) as [{ maxOrder: number }];
      const created = await tx
        .insert(schoolClass)
        .values(
          names.map((n, i) => ({
            schoolId: req.auth!.schoolId,
            name: n,
            sortOrder: maxOrder + (i + 1) * 10,
            ...stamp(req, 'create'),
          })),
        )
        .returning();
      for (const c of created) await audit(tx, req, 'create', 'class', c.id, { name: c.name });
      return created;
    });
    return reply.code(201).send(rows);
  });

  app.patch('/classes/:id', { preHandler: requireRole(ADMIN) }, async (req) => {
    const { id } = idParam.parse(req.params);
    const changes = updateClass.parse(req.body);
    return inSchool(app, req, async (tx) => {
      const [row] = await tx
        .update(schoolClass)
        .set({ ...changes, ...stamp(req, 'update') })
        .where(eq(schoolClass.id, id))
        .returning();
      if (!row) throw notFound('Class');
      await audit(tx, req, 'update', 'class', id, changes);
      return row;
    });
  });

  app.get('/sections', { preHandler: requireRole(STAFF) }, async (req) => {
    const { academicYearId } = listSections.parse(req.query);
    return inSchool(app, req, (tx) =>
      tx
        .select({
          id: section.id,
          academicYearId: section.academicYearId,
          classId: section.classId,
          className: schoolClass.name,
          name: section.name,
          classTeacherMembershipId: section.classTeacherMembershipId,
          capacity: section.capacity,
        })
        .from(section)
        .innerJoin(schoolClass, eq(schoolClass.id, section.classId))
        .where(academicYearId ? eq(section.academicYearId, academicYearId) : undefined)
        .orderBy(asc(schoolClass.sortOrder), asc(section.name)),
    );
  });

  app.post('/sections', { preHandler: requireRole(ADMIN) }, async (req, reply) => {
    const input = createSection.parse(req.body);
    const row = await inSchool(app, req, async (tx) => {
      await assertTeacher(tx, input.classTeacherMembershipId);
      const [cls] = await tx
        .select({ status: schoolClass.status })
        .from(schoolClass)
        .where(and(eq(schoolClass.id, input.classId)));
      if (!cls) throw notFound('Class');
      if (cls.status === 'archived') throw badRequest('That class is archived.');
      const [created] = await tx
        .insert(section)
        .values({ ...input, schoolId: req.auth!.schoolId, ...stamp(req, 'create') })
        .returning();
      await audit(tx, req, 'create', 'section', created!.id, input);
      return created!;
    });
    return reply.code(201).send(row);
  });

  app.patch('/sections/:id', { preHandler: requireRole(ADMIN) }, async (req) => {
    const { id } = idParam.parse(req.params);
    const changes = updateSection.parse(req.body);
    return inSchool(app, req, async (tx) => {
      await assertTeacher(tx, changes.classTeacherMembershipId);
      const [row] = await tx
        .update(section)
        .set({ ...changes, ...stamp(req, 'update') })
        .where(eq(section.id, id))
        .returning();
      if (!row) throw notFound('Section');
      await audit(tx, req, 'update', 'section', id, changes);
      return row;
    });
  });
}
