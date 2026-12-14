import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { asc, eq, section, sectionSubject, subject } from '@attloc/db';
import { ADMIN, requireRole, STAFF } from '../../auth.js';
import { audit, inSchool, stamp } from '../../context.js';
import { badRequest, notFound } from '../../errors.js';
import { assertTeacher } from './classes.routes.js';
import { idParam, name } from './common.js';

const createSubject = z.object({
  name: name(60),
  code: z.string().trim().max(20).nullable().optional(),
});
const updateSubject = z
  .object({
    name: name(60),
    code: z.string().trim().max(20).nullable(),
    status: z.enum(['active', 'archived']),
  })
  .partial();

/** The full list of subjects on a section and who teaches each (FR-SET-04). */
const sectionSubjects = z.object({
  subjects: z
    .array(z.object({ subjectId: z.uuid(), teacherMembershipId: z.uuid().nullable().optional() }))
    .max(30),
});

export async function subjectRoutes(app: FastifyInstance): Promise<void> {
  app.get('/subjects', { preHandler: requireRole(STAFF) }, async (req) =>
    inSchool(app, req, (tx) => tx.select().from(subject).orderBy(asc(subject.name))),
  );

  app.post('/subjects', { preHandler: requireRole(ADMIN) }, async (req, reply) => {
    const input = createSubject.parse(req.body);
    const row = await inSchool(app, req, async (tx) => {
      const [created] = await tx
        .insert(subject)
        .values({ ...input, schoolId: req.auth!.schoolId, ...stamp(req, 'create') })
        .returning();
      await audit(tx, req, 'create', 'subject', created!.id, input);
      return created!;
    });
    return reply.code(201).send(row);
  });

  app.patch('/subjects/:id', { preHandler: requireRole(ADMIN) }, async (req) => {
    const { id } = idParam.parse(req.params);
    const changes = updateSubject.parse(req.body);
    return inSchool(app, req, async (tx) => {
      const [row] = await tx
        .update(subject)
        .set({ ...changes, ...stamp(req, 'update') })
        .where(eq(subject.id, id))
        .returning();
      if (!row) throw notFound('Subject');
      await audit(tx, req, 'update', 'subject', id, changes);
      return row;
    });
  });

  app.get('/sections/:id/subjects', { preHandler: requireRole(STAFF) }, async (req) => {
    const { id } = idParam.parse(req.params);
    return inSchool(app, req, (tx) =>
      tx
        .select({
          subjectId: sectionSubject.subjectId,
          subjectName: subject.name,
          teacherMembershipId: sectionSubject.teacherMembershipId,
        })
        .from(sectionSubject)
        .innerJoin(subject, eq(subject.id, sectionSubject.subjectId))
        .where(eq(sectionSubject.sectionId, id))
        .orderBy(asc(subject.name)),
    );
  });

  /** Replace the section's subject list in one go, as the setup screen saves it. */
  app.put('/sections/:id/subjects', { preHandler: requireRole(ADMIN) }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { subjects } = sectionSubjects.parse(req.body);
    if (new Set(subjects.map((s) => s.subjectId)).size !== subjects.length) {
      throw badRequest('The same subject is listed twice.');
    }
    return inSchool(app, req, async (tx) => {
      const [sec] = await tx.select({ id: section.id }).from(section).where(eq(section.id, id));
      if (!sec) throw notFound('Section');
      for (const s of subjects) await assertTeacher(tx, s.teacherMembershipId);
      await tx.delete(sectionSubject).where(eq(sectionSubject.sectionId, id));
      if (subjects.length > 0) {
        await tx.insert(sectionSubject).values(
          subjects.map((s) => ({
            schoolId: req.auth!.schoolId,
            sectionId: id,
            subjectId: s.subjectId,
            teacherMembershipId: s.teacherMembershipId ?? null,
            ...stamp(req, 'create'),
          })),
        );
      }
      await audit(tx, req, 'update', 'section_subjects', id, { subjects });
      return { sectionId: id, subjects };
    });
  });
}
