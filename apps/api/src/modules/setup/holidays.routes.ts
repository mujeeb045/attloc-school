import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { academicYear, asc, eq, holiday, inArray, schoolClass, type Tx } from '@attloc/db';
import { ADMIN, requireRole, STAFF } from '../../auth.js';
import { audit, inSchool, stamp } from '../../context.js';
import { badRequest, notFound } from '../../errors.js';
import { idParam, isoDate, name } from './common.js';

/**
 * Holiday calendar (FR-SET-05, CHG-10). Each holiday is for students, staff or everyone, and
 * optionally for some classes only. Sending the holiday notice and the day-before reminder
 * comes with notices (WBS 1.4.6); the choices are stored now.
 */
const fields = {
  fromDate: isoDate,
  toDate: isoDate,
  name: name(80),
  audience: z.enum(['everyone', 'students', 'staff']),
  classIds: z.array(z.uuid()).max(30),
  notifyOnAdd: z.boolean(),
  remindDayBefore: z.boolean(),
};

const createHoliday = z.object({
  academicYearId: z.uuid(),
  ...fields,
  toDate: isoDate.optional(),
  audience: fields.audience.default('everyone'),
  classIds: fields.classIds.default([]),
  notifyOnAdd: fields.notifyOnAdd.default(true),
  remindDayBefore: fields.remindDayBefore.default(true),
});

const updateHoliday = z.object(fields).partial();
const listHolidays = z.object({ academicYearId: z.uuid().optional() });

async function checkHoliday(
  tx: Tx,
  h: {
    academicYearId: string;
    fromDate: string;
    toDate: string;
    audience: string;
    classIds: string[];
  },
) {
  if (h.toDate < h.fromDate) throw badRequest('The holiday must end on or after its first day.');
  const [year] = await tx.select().from(academicYear).where(eq(academicYear.id, h.academicYearId));
  if (!year) throw notFound('Academic year');
  if (h.fromDate < year.startsOn || h.toDate > year.endsOn) {
    throw badRequest(
      `The holiday must fall inside ${year.label} (${year.startsOn} to ${year.endsOn}).`,
    );
  }
  if (h.classIds.length > 0) {
    if (h.audience === 'staff')
      throw badRequest('A staff-only holiday cannot be for some classes.');
    const found = await tx
      .select({ id: schoolClass.id })
      .from(schoolClass)
      .where(inArray(schoolClass.id, h.classIds));
    if (found.length !== new Set(h.classIds).size)
      throw badRequest('Choose classes of this school.');
  }
}

async function findHoliday(tx: Tx, id: string) {
  const [row] = await tx.select().from(holiday).where(eq(holiday.id, id));
  if (!row) throw notFound('Holiday');
  return row;
}

export async function holidayRoutes(app: FastifyInstance): Promise<void> {
  app.get('/holidays', { preHandler: requireRole(STAFF) }, async (req) => {
    const { academicYearId } = listHolidays.parse(req.query);
    return inSchool(app, req, (tx) =>
      tx
        .select()
        .from(holiday)
        .where(academicYearId ? eq(holiday.academicYearId, academicYearId) : undefined)
        .orderBy(asc(holiday.fromDate)),
    );
  });

  app.post('/holidays', { preHandler: requireRole(ADMIN) }, async (req, reply) => {
    const input = createHoliday.parse(req.body);
    const values = { ...input, toDate: input.toDate ?? input.fromDate };
    const row = await inSchool(app, req, async (tx) => {
      await checkHoliday(tx, values);
      const [created] = await tx
        .insert(holiday)
        .values({ ...values, schoolId: req.auth!.schoolId, ...stamp(req, 'create') })
        .returning();
      await audit(tx, req, 'create', 'holiday', created!.id, values);
      return created!;
    });
    return reply.code(201).send(row);
  });

  app.patch('/holidays/:id', { preHandler: requireRole(ADMIN) }, async (req) => {
    const { id } = idParam.parse(req.params);
    const changes = updateHoliday.parse(req.body);
    return inSchool(app, req, async (tx) => {
      const current = await findHoliday(tx, id);
      await checkHoliday(tx, { ...current, ...changes });
      const [row] = await tx
        .update(holiday)
        .set({ ...changes, ...stamp(req, 'update') })
        .where(eq(holiday.id, id))
        .returning();
      await audit(tx, req, 'update', 'holiday', id, changes);
      return row;
    });
  });

  app.delete('/holidays/:id', { preHandler: requireRole(ADMIN) }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    await inSchool(app, req, async (tx) => {
      const current = await findHoliday(tx, id);
      await tx.delete(holiday).where(eq(holiday.id, id));
      await audit(tx, req, 'update', 'holiday', id, { deleted: current });
    });
    return reply.code(204).send();
  });
}
