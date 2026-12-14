import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { academicYear, asc, eq, type Tx } from '@attloc/db';
import { ADMIN, requireRole, STAFF } from '../../auth.js';
import { audit, inSchool, stamp } from '../../context.js';
import { badRequest, notFound } from '../../errors.js';
import { idParam, isoDate, timeOfDay } from './common.js';

const settings = {
  saturdayRule: z.enum(['all_working', 'all_off', '2nd_4th_off', '1st_3rd_off']),
  schoolStartTime: timeOfDay.nullable(),
  staffStartTime: timeOfDay.nullable(),
  lateAfterMinutes: z.number().int().min(0).max(240),
};

/**
 * A new academic year. Only the start year is required: it runs 1 April to 31 March by default
 * (FR-SET-02), and both dates can be changed.
 */
const createYear = z.object({
  startYear: z.number().int().min(2020).max(2100),
  startsOn: isoDate.optional(),
  endsOn: isoDate.optional(),
  ...z.object(settings).partial().shape,
});

const updateYear = z
  .object({ startsOn: isoDate, endsOn: isoDate, ...settings })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export function yearLabel(startYear: number): string {
  return `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`;
}

function checkSpan(startsOn: string, endsOn: string): void {
  if (endsOn <= startsOn) throw badRequest('The year must end after it starts.');
  const days = (Date.parse(endsOn) - Date.parse(startsOn)) / 86_400_000;
  if (days > 400) throw badRequest('An academic year can be at most about 13 months long.');
}

async function findYear(tx: Tx, id: string) {
  const [row] = await tx.select().from(academicYear).where(eq(academicYear.id, id));
  if (!row) throw notFound('Academic year');
  return row;
}

export async function yearRoutes(app: FastifyInstance): Promise<void> {
  app.get('/academic-years', { preHandler: requireRole(STAFF) }, async (req) =>
    inSchool(app, req, (tx) => tx.select().from(academicYear).orderBy(asc(academicYear.startsOn))),
  );

  app.post('/academic-years', { preHandler: requireRole(ADMIN) }, async (req, reply) => {
    const input = createYear.parse(req.body);
    const startsOn = input.startsOn ?? `${input.startYear}-04-01`;
    const endsOn = input.endsOn ?? `${input.startYear + 1}-03-31`;
    if (!startsOn.startsWith(String(input.startYear))) {
      throw badRequest(`The year ${yearLabel(input.startYear)} must start in ${input.startYear}.`);
    }
    checkSpan(startsOn, endsOn);

    const row = await inSchool(app, req, async (tx) => {
      // The school's first year becomes current at once; later years wait for the roll-over.
      const existing = await tx.select({ id: academicYear.id }).from(academicYear).limit(1);
      const isFirst = existing.length === 0;
      const [created] = await tx
        .insert(academicYear)
        .values({
          schoolId: req.auth!.schoolId,
          label: yearLabel(input.startYear),
          startsOn,
          endsOn,
          saturdayRule: input.saturdayRule,
          schoolStartTime: input.schoolStartTime,
          staffStartTime: input.staffStartTime,
          lateAfterMinutes: input.lateAfterMinutes,
          isCurrent: isFirst,
          status: isFirst ? 'current' : 'planned',
          ...stamp(req, 'create'),
        })
        .returning();
      await audit(tx, req, 'create', 'academic_year', created!.id, input);
      return created!;
    });
    return reply.code(201).send(row);
  });

  app.patch('/academic-years/:id', { preHandler: requireRole(ADMIN) }, async (req) => {
    const { id } = idParam.parse(req.params);
    const changes = updateYear.parse(req.body);
    return inSchool(app, req, async (tx) => {
      const year = await findYear(tx, id);
      if (year.status === 'closed') throw badRequest('A closed year cannot be changed.');
      checkSpan(changes.startsOn ?? year.startsOn, changes.endsOn ?? year.endsOn);
      const [row] = await tx
        .update(academicYear)
        .set({ ...changes, ...stamp(req, 'update') })
        .where(eq(academicYear.id, id))
        .returning();
      await audit(tx, req, 'update', 'academic_year', id, changes);
      return row;
    });
  });
}
