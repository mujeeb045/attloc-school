import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  academicYear,
  and,
  asc,
  cancelUnpaidDues,
  createDuesForStudent,
  enrolment,
  eq,
  feeHead,
  feeStructure,
  feeStructureItem,
  inArray,
  lateFeeRule,
  schoolClass,
  sql,
  studentDue,
  type Tx,
} from '@attloc/db';
import { authOf, requireRole } from '../../auth.js';
import { audit, inSchool, stamp } from '../../context.js';
import { AppError, badRequest, notFound } from '../../errors.js';
import { idParam, isoDate, name } from '../setup/common.js';
import { todayIst } from './util.js';

/*
 * Fee heads and fee structures (FR-FEE-01, 02, 03, 04 late fee rule). One structure per
 * class and year. A draft can be edited freely; publishing creates every enrolled student's
 * dues. A published structure is changed by unpublishing it, which is allowed only while no
 * money has been paid or conceded against its dues.
 */

export const OFFICE = requireRole(['admin', 'accountant']);

const DEFAULT_HEADS: { name: string; kind: 'tuition' | 'admission' | 'transport' | 'exam' }[] = [
  { name: 'Tuition fee', kind: 'tuition' },
  { name: 'Admission fee', kind: 'admission' },
  { name: 'Transport fee', kind: 'transport' },
  { name: 'Exam fee', kind: 'exam' },
];

const headInput = z.object({
  name: name(60),
  kind: z.enum(['tuition', 'admission', 'transport', 'exam', 'other']).default('other'),
});
const headUpdate = headInput.extend({ status: z.enum(['active', 'off']) }).partial();

const money = z.number().int().min(0).max(100_000_000_00);
const itemInput = z.object({
  feeHeadId: z.uuid(),
  frequency: z.enum(['one_time', 'monthly', 'quarterly', 'term', 'half_yearly', 'annual']),
  appliesTo: z.enum(['all', 'new_admissions', 'opted_in']).default('all'),
  instalmentLabel: z.string().trim().max(40).default(''),
  dueOn: isoDate,
  amountPaise: money,
});
const structureInput = z.object({
  academicYearId: z.uuid(),
  classId: z.uuid(),
  name: name(60).optional(),
  items: z.array(itemInput).max(200),
  lateFee: z
    .object({
      kind: z.enum(['fixed', 'per_day']),
      amountPaise: money.min(1),
      graceDays: z.number().int().min(0).max(90).default(0),
      maxPaise: money.nullable().optional(),
    })
    .nullable()
    .optional(),
});

async function listHeads(tx: Tx, req: FastifyRequest) {
  let heads = await tx.select().from(feeHead).orderBy(asc(feeHead.sortOrder), asc(feeHead.name));
  if (heads.length === 0) {
    heads = await tx
      .insert(feeHead)
      .values(
        DEFAULT_HEADS.map((h, i) => ({
          ...h,
          schoolId: authOf(req).schoolId,
          sortOrder: (i + 1) * 10,
          ...stamp(req, 'create'),
        })),
      )
      .onConflictDoNothing()
      .returning();
    heads.sort((a, b) => a.sortOrder - b.sortOrder);
  }
  return heads;
}

async function structureDetail(tx: Tx, id: string) {
  const [s] = await tx.select().from(feeStructure).where(eq(feeStructure.id, id));
  if (!s) throw notFound('Fee structure');
  const items = await tx
    .select({
      id: feeStructureItem.id,
      feeHeadId: feeStructureItem.feeHeadId,
      headName: feeHead.name,
      frequency: feeStructureItem.frequency,
      appliesTo: feeStructureItem.appliesTo,
      instalmentLabel: feeStructureItem.instalmentLabel,
      dueOn: feeStructureItem.dueOn,
      amountPaise: feeStructureItem.amountPaise,
    })
    .from(feeStructureItem)
    .innerJoin(feeHead, eq(feeHead.id, feeStructureItem.feeHeadId))
    .where(eq(feeStructureItem.feeStructureId, id))
    .orderBy(asc(feeHead.sortOrder), asc(feeStructureItem.dueOn));
  const [late] = await tx.select().from(lateFeeRule).where(eq(lateFeeRule.feeStructureId, id));
  const [dues] = await tx
    .select({
      students: sql<number>`count(distinct ${studentDue.studentId})::int`,
      withMoney: sql<number>`count(*) filter (where ${studentDue.paidPaise} > 0 or ${studentDue.concessionPaise} > 0)::int`,
    })
    .from(studentDue)
    .innerJoin(feeStructureItem, eq(feeStructureItem.id, studentDue.feeStructureItemId))
    .where(and(eq(feeStructureItem.feeStructureId, id), sql`${studentDue.status} <> 'cancelled'`));
  return {
    ...s,
    items,
    lateFee: late
      ? {
          kind: late.kind,
          amountPaise: late.amountPaise,
          graceDays: late.graceDays,
          maxPaise: late.maxPaise,
        }
      : null,
    studentsBilled: dues!.students,
    canUnpublish: s.status === 'published' && dues!.withMoney === 0,
  };
}

export function registerStructures(app: FastifyInstance) {
  app.get('/fee-heads', { preHandler: OFFICE }, (req) =>
    inSchool(app, req, (tx) => listHeads(tx, req)),
  );

  app.post('/fee-heads', { preHandler: OFFICE }, async (req, reply) => {
    const input = headInput.parse(req.body);
    const row = await inSchool(app, req, async (tx) => {
      const heads = await listHeads(tx, req);
      const [created] = await tx
        .insert(feeHead)
        .values({
          ...input,
          schoolId: authOf(req).schoolId,
          sortOrder: Math.max(0, ...heads.map((h) => h.sortOrder)) + 10,
          ...stamp(req, 'create'),
        })
        .returning();
      await audit(tx, req, 'create', 'fee_head', created!.id, input);
      return created;
    });
    return reply.code(201).send(row);
  });

  app.patch('/fee-heads/:id', { preHandler: OFFICE }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = headUpdate.parse(req.body);
    return inSchool(app, req, async (tx) => {
      const [row] = await tx
        .update(feeHead)
        .set({ ...input, ...stamp(req, 'update') })
        .where(eq(feeHead.id, id))
        .returning();
      if (!row) throw notFound('Fee head');
      await audit(tx, req, 'update', 'fee_head', id, input);
      return row;
    });
  });

  /** Every class of the year with its structure's state and yearly total per student. */
  app.get('/fee-structures', { preHandler: OFFICE }, async (req) => {
    const { academicYearId } = z.object({ academicYearId: z.uuid() }).parse(req.query);
    return inSchool(app, req, async (tx) => {
      const classes = await tx
        .select({ id: schoolClass.id, name: schoolClass.name })
        .from(schoolClass)
        .where(eq(schoolClass.status, 'active'))
        .orderBy(asc(schoolClass.sortOrder));
      const structures = await tx
        .select({
          id: feeStructure.id,
          classId: feeStructure.classId,
          status: feeStructure.status,
          totalPaise: sql<string>`coalesce(sum(${feeStructureItem.amountPaise}) filter (where ${feeStructureItem.appliesTo} = 'all'), 0)`,
        })
        .from(feeStructure)
        .leftJoin(feeStructureItem, eq(feeStructureItem.feeStructureId, feeStructure.id))
        .where(eq(feeStructure.academicYearId, academicYearId))
        .groupBy(feeStructure.id);
      return classes.map((c) => {
        const s = structures.find((x) => x.classId === c.id);
        return {
          classId: c.id,
          className: c.name,
          structureId: s?.id ?? null,
          status: s?.status ?? null,
          totalPaise: s ? Number(s.totalPaise) : 0,
        };
      });
    });
  });

  app.get('/fee-structures/:id', { preHandler: OFFICE }, async (req) => {
    const { id } = idParam.parse(req.params);
    return inSchool(app, req, (tx) => structureDetail(tx, id));
  });

  /** Save a class's structure for the year (a draft; published ones must be unpublished). */
  app.put('/fee-structures', { preHandler: OFFICE }, async (req) => {
    const input = structureInput.parse(req.body);
    return inSchool(app, req, async (tx) => {
      const [year] = await tx
        .select()
        .from(academicYear)
        .where(eq(academicYear.id, input.academicYearId));
      if (!year) throw notFound('Academic year');
      if (year.status === 'closed') throw badRequest('That year is closed.');
      const [cls] = await tx.select().from(schoolClass).where(eq(schoolClass.id, input.classId));
      if (!cls) throw notFound('Class');
      const headIds = [...new Set(input.items.map((i) => i.feeHeadId))];
      if (headIds.length) {
        const found = await tx
          .select({ id: feeHead.id })
          .from(feeHead)
          .where(inArray(feeHead.id, headIds));
        if (found.length !== headIds.length) throw badRequest('A fee head was not found.');
      }
      for (const i of input.items) {
        if (i.dueOn < year.startsOn || i.dueOn > year.endsOn) {
          throw badRequest(`Due dates must fall within ${year.label}.`);
        }
      }

      let [s] = await tx
        .select()
        .from(feeStructure)
        .where(
          and(
            eq(feeStructure.academicYearId, input.academicYearId),
            eq(feeStructure.classId, input.classId),
          ),
        );
      if (s?.status === 'published') {
        throw new AppError(
          409,
          'published',
          'This fee structure is published. Unpublish it before changing it.',
        );
      }
      if (!s) {
        [s] = await tx
          .insert(feeStructure)
          .values({
            schoolId: authOf(req).schoolId,
            academicYearId: input.academicYearId,
            classId: input.classId,
            name: input.name ?? `Class ${cls.name} ${year.label}`,
            ...stamp(req, 'create'),
          })
          .returning();
      } else if (input.name) {
        await tx
          .update(feeStructure)
          .set({ name: input.name, ...stamp(req, 'update') })
          .where(eq(feeStructure.id, s.id));
      }
      const structureId = s!.id;
      await tx.delete(feeStructureItem).where(eq(feeStructureItem.feeStructureId, structureId));
      if (input.items.length) {
        await tx.insert(feeStructureItem).values(
          input.items.map((i) => ({
            ...i,
            schoolId: authOf(req).schoolId,
            feeStructureId: structureId,
            ...stamp(req, 'create'),
          })),
        );
      }
      await tx.delete(lateFeeRule).where(eq(lateFeeRule.feeStructureId, structureId));
      if (input.lateFee) {
        await tx.insert(lateFeeRule).values({
          schoolId: authOf(req).schoolId,
          feeStructureId: structureId,
          kind: input.lateFee.kind,
          amountPaise: input.lateFee.amountPaise,
          graceDays: input.lateFee.graceDays,
          maxPaise: input.lateFee.maxPaise ?? null,
          ...stamp(req, 'create'),
        });
      }
      await audit(tx, req, 'update', 'fee_structure', structureId, {
        items: input.items.length,
        lateFee: input.lateFee ?? null,
      });
      return structureDetail(tx, structureId);
    });
  });

  /** Publish: every student in the class (and children joining it) gets their dues. */
  app.post('/fee-structures/:id/publish', { preHandler: OFFICE }, async (req) => {
    const { id } = idParam.parse(req.params);
    return inSchool(app, req, async (tx) => {
      const [s] = await tx.select().from(feeStructure).where(eq(feeStructure.id, id));
      if (!s) throw notFound('Fee structure');
      if (s.status === 'published') throw badRequest('It is already published.');
      const [{ n }] = (await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(feeStructureItem)
        .where(eq(feeStructureItem.feeStructureId, id))) as [{ n: number }];
      if (n === 0) throw badRequest('Add at least one fee first.');
      await tx
        .update(feeStructure)
        .set({ status: 'published', publishedAt: new Date(), ...stamp(req, 'update') })
        .where(eq(feeStructure.id, id));
      const enrolled = await tx
        .select({ studentId: enrolment.studentId, status: enrolment.status })
        .from(enrolment)
        .where(
          and(
            eq(enrolment.academicYearId, s.academicYearId),
            eq(enrolment.classId, s.classId),
            inArray(enrolment.status, ['active', 'joining']),
          ),
        );
      let dues = 0;
      for (const e of enrolled) {
        const made = await createDuesForStudent(tx, {
          schoolId: s.schoolId,
          studentId: e.studentId,
          academicYearId: s.academicYearId,
          classId: s.classId,
          joining: e.status === 'joining',
          actorUserId: authOf(req).userId,
          today: todayIst(),
        });
        dues += made.length;
      }
      await audit(tx, req, 'approve', 'fee_structure', id, { students: enrolled.length, dues });
      return { ...(await structureDetail(tx, id)), duesCreated: dues };
    });
  });

  /** Take a published structure back to draft, cancelling its dues (only if unpaid). */
  app.post('/fee-structures/:id/unpublish', { preHandler: OFFICE }, async (req) => {
    const { id } = idParam.parse(req.params);
    return inSchool(app, req, async (tx) => {
      const detail = await structureDetail(tx, id);
      if (detail.status !== 'published') throw badRequest('It is not published.');
      if (!detail.canUnpublish) {
        throw new AppError(
          409,
          'fees_paid',
          'Some students have already paid or been given a concession on these fees. Change their fees one by one instead.',
        );
      }
      const dueIds = (
        await tx
          .select({ id: studentDue.id })
          .from(studentDue)
          .innerJoin(feeStructureItem, eq(feeStructureItem.id, studentDue.feeStructureItemId))
          .where(eq(feeStructureItem.feeStructureId, id))
      ).map((d) => d.id);
      const { cancelled } = await cancelUnpaidDues(
        tx,
        dueIds,
        'fee structure unpublished',
        authOf(req).userId,
        todayIst(),
      );
      await tx
        .update(feeStructure)
        .set({ status: 'draft', publishedAt: null, ...stamp(req, 'update') })
        .where(eq(feeStructure.id, id));
      await audit(tx, req, 'cancel', 'fee_structure', id, { duesCancelled: cancelled });
      return structureDetail(tx, id);
    });
  });
}
