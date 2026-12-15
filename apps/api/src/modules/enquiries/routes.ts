import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  academicYear,
  asc,
  enquiry,
  enquiryChild,
  enquiryEvent,
  eq,
  inArray,
  schoolClass,
  schoolMembership,
  sql,
  userAccount,
  type Tx,
} from '@attloc/db';
import { mobileSchema } from '@attloc/shared';
import { authOf, requireRole } from '../../auth.js';
import { audit, inSchool, stamp } from '../../context.js';
import { AppError, badRequest, notFound } from '../../errors.js';
import { idParam, isoDate, name } from '../setup/common.js';

/*
 * Admission enquiries (FR-STU-08, CHG-18).
 * new -> with_principal (sent) -> approved | more_info | not_joining -> admitted.
 * The office (Admin, Accountant) records and sends; a principal (an Admin with "approve
 * admissions") decides; the office then admits each child from the Add student form.
 * Push to principals arrives with notifications (WBS 1.4.6); until then the Enquiries page
 * shows what waits for them.
 */

const OFFICE = requireRole(['admin', 'accountant']);

const childInput = z.object({
  name: name(100),
  dob: isoDate.nullable().optional(),
  gender: z.enum(['male', 'female', 'other']).nullable().optional(),
  classId: z.uuid(),
  currentSchool: z.string().trim().max(120).nullable().optional(),
});

const enquiryFields = z.object({
  academicYearId: z.uuid().optional(),
  parentName: name(100),
  relation: z.enum(['father', 'mother', 'guardian']),
  mobile: mobileSchema,
  altMobile: mobileSchema.nullable().optional(),
  email: z.email().nullable().optional(),
  area: z.string().trim().max(100).nullable().optional(),
  siblingStudentId: z.uuid().nullable().optional(),
  transportNeeded: z.boolean().default(false),
  heardFrom: z
    .enum(['friend', 'sibling', 'website', 'social_media', 'banner', 'walk_in', 'phone', 'other'])
    .nullable()
    .optional(),
  followUpOn: isoDate.nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
});

const createEnquiry = enquiryFields.extend({
  children: z.array(childInput).min(1, 'Add the child').max(5),
  /** The parent agreed to the school keeping these details (DPDP). */
  consent: z.literal(true, { message: 'Confirm that the parent agreed to share these details' }),
  /** Send to the principal straight away. */
  send: z.boolean().default(true),
});

const updateEnquiry = enquiryFields.partial().extend({
  children: z
    .array(childInput.extend({ id: z.uuid().optional() }))
    .min(1)
    .max(5)
    .optional(),
});

const decision = z.object({
  decision: z.enum(['approved', 'more_info', 'not_joining']),
  note: z.string().trim().max(500).optional(),
});

const listQuery = z.object({
  status: z
    .enum([
      'open',
      'new',
      'with_principal',
      'more_info',
      'approved',
      'admitted',
      'not_joining',
      'all',
    ])
    .default('open'),
  q: z.string().trim().max(60).optional(),
});

/** Today plus 12 months: when a not admitted enquiry is removed. */
function deleteAfter(now = new Date()): string {
  const d = new Date(now);
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d.toISOString().slice(0, 10);
}

export async function canDecide(tx: Tx, req: FastifyRequest): Promise<boolean> {
  const auth = authOf(req);
  if (!auth.roles.includes('admin')) return false;
  const [m] = await tx
    .select({ ok: schoolMembership.canApproveAdmissions })
    .from(schoolMembership)
    .where(eq(schoolMembership.id, auth.membershipId));
  return m?.ok ?? false;
}

async function event(
  tx: Tx,
  req: FastifyRequest,
  enquiryId: string,
  action: (typeof enquiryEvent.$inferInsert)['action'],
  note?: string | null,
) {
  await tx.insert(enquiryEvent).values({
    schoolId: authOf(req).schoolId,
    enquiryId,
    actorUserId: authOf(req).userId,
    action,
    note: note ?? null,
  });
}

async function findEnquiry(tx: Tx, id: string) {
  const [row] = await tx.select().from(enquiry).where(eq(enquiry.id, id));
  if (!row) throw notFound('Enquiry');
  return row;
}

async function checkClasses(tx: Tx, classIds: string[]) {
  const found = await tx
    .select({ id: schoolClass.id })
    .from(schoolClass)
    .where(inArray(schoolClass.id, classIds));
  if (found.length !== new Set(classIds).size) throw badRequest('That class was not found.');
}

/** Year sought: the given one, else the current year. */
async function yearFor(tx: Tx, yearId?: string) {
  const [year] = await tx
    .select({ id: academicYear.id })
    .from(academicYear)
    .where(yearId ? eq(academicYear.id, yearId) : eq(academicYear.isCurrent, true));
  if (!year) throw badRequest('Set up the academic year first.');
  return year.id;
}

export async function enquiryRoutes(app: FastifyInstance): Promise<void> {
  async function detail(tx: Tx, req: FastifyRequest, id: string) {
    const e = await findEnquiry(tx, id);
    const children = await tx
      .select({
        id: enquiryChild.id,
        name: enquiryChild.name,
        dob: enquiryChild.dob,
        gender: enquiryChild.gender,
        classId: enquiryChild.classId,
        className: schoolClass.name,
        currentSchool: enquiryChild.currentSchool,
        studentId: enquiryChild.studentId,
      })
      .from(enquiryChild)
      .innerJoin(schoolClass, eq(schoolClass.id, enquiryChild.classId))
      .where(eq(enquiryChild.enquiryId, id))
      .orderBy(asc(enquiryChild.createdAt));
    const events = await tx
      .select({
        action: enquiryEvent.action,
        note: enquiryEvent.note,
        at: enquiryEvent.at,
        actorUserId: enquiryEvent.actorUserId,
      })
      .from(enquiryEvent)
      .where(eq(enquiryEvent.enquiryId, id))
      .orderBy(asc(enquiryEvent.at));
    // Names of who did what: logins are platform rows; the school can read display names.
    const actors = events.length
      ? await tx
          .select({ id: userAccount.id, name: userAccount.displayName })
          .from(userAccount)
          .where(inArray(userAccount.id, [...new Set(events.map((ev) => ev.actorUserId))]))
      : [];
    const nameOf = new Map(actors.map((a) => [a.id, a.name]));
    const { createdBy: _c, updatedBy: _u, ...rest } = e;
    return {
      ...rest,
      children,
      events: events.map(({ actorUserId, ...ev }) => ({
        ...ev,
        by: nameOf.get(actorUserId) ?? null,
      })),
      canDecide: await canDecide(tx, req),
    };
  }

  app.get('/enquiries', { preHandler: OFFICE }, async (req) => {
    const query = listQuery.parse(req.query);
    return inSchool(app, req, async (tx) => {
      const filters = [sql`true`];
      if (query.status === 'open') {
        filters.push(sql`e.status in ('new', 'with_principal', 'more_info', 'approved')`);
      } else if (query.status !== 'all') filters.push(sql`e.status = ${query.status}`);
      if (query.q) {
        const q = `%${query.q.toLowerCase()}%`;
        filters.push(sql`(lower(e.parent_name) like ${q} or e.mobile like ${q} or lower(e.enquiry_no) like ${q}
          or exists (select 1 from enquiry_child c where c.enquiry_id = e.id and lower(c.name) like ${q}))`);
      }
      const rows = await tx.execute<{
        id: string;
        enquiry_no: string;
        parent_name: string;
        mobile: string;
        status: string;
        follow_up_on: string | null;
        created_at: string;
        children: { name: string; className: string; studentId: string | null }[];
      }>(sql`
        select e.id, e.enquiry_no, e.parent_name, e.mobile, e.status, e.follow_up_on, e.created_at,
          coalesce((select json_agg(json_build_object('name', c.name, 'className', cl.name, 'studentId', c.student_id) order by c.created_at)
            from enquiry_child c join class cl on cl.id = c.class_id where c.enquiry_id = e.id), '[]') as children
        from enquiry e
        where ${sql.join(filters, sql` and `)}
        order by case e.status when 'with_principal' then 0 when 'approved' then 1 when 'more_info' then 2 when 'new' then 3 else 4 end,
                 e.created_at desc
        limit 200`);
      return {
        canDecide: await canDecide(tx, req),
        enquiries: rows.rows.map((r) => ({
          id: r.id,
          enquiryNo: r.enquiry_no,
          parentName: r.parent_name,
          mobile: r.mobile,
          status: r.status,
          followUpOn: r.follow_up_on,
          createdAt: r.created_at,
          children: r.children,
        })),
      };
    });
  });

  app.post('/enquiries', { preHandler: OFFICE }, async (req, reply) => {
    const input = createEnquiry.parse(req.body);
    const row = await inSchool(app, req, async (tx) => {
      const yearId = await yearFor(tx, input.academicYearId);
      await checkClasses(
        tx,
        input.children.map((c) => c.classId),
      );
      // ENQ-0001, ENQ-0002 ... per school. A lock keeps two desks from taking one number.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('enquiry_no:' || ${authOf(req).schoolId}))`,
      );
      const [{ next }] = (
        await tx.execute<{ next: number }>(
          sql`select coalesce(max(substring(enquiry_no from 5)::int), 0) + 1 as next from enquiry`,
        )
      ).rows as [{ next: number }];
      const { children, consent: _consent, send, academicYearId: _y, ...fields } = input;
      const [created] = await tx
        .insert(enquiry)
        .values({
          ...fields,
          schoolId: authOf(req).schoolId,
          enquiryNo: `ENQ-${String(next).padStart(4, '0')}`,
          academicYearId: yearId,
          siblingInSchool: !!fields.siblingStudentId,
          status: send ? 'with_principal' : 'new',
          consentAt: new Date(),
          deleteAfter: deleteAfter(),
          ...stamp(req, 'create'),
        })
        .returning({ id: enquiry.id });
      const id = created!.id;
      await tx.insert(enquiryChild).values(
        children.map((c) => ({
          ...c,
          schoolId: authOf(req).schoolId,
          enquiryId: id,
          ...stamp(req, 'create'),
        })),
      );
      await event(tx, req, id, 'created');
      if (send) await event(tx, req, id, 'sent');
      await audit(tx, req, 'create', 'enquiry', id, { children: children.length, send });
      return detail(tx, req, id);
    });
    return reply.code(201).send(row);
  });

  app.get('/enquiries/:id', { preHandler: OFFICE }, async (req) => {
    const { id } = idParam.parse(req.params);
    return inSchool(app, req, (tx) => detail(tx, req, id));
  });

  app.patch('/enquiries/:id', { preHandler: OFFICE }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { children, academicYearId, ...fields } = updateEnquiry.parse(req.body);
    return inSchool(app, req, async (tx) => {
      const e = await findEnquiry(tx, id);
      if (e.status === 'admitted' || e.status === 'not_joining') {
        throw badRequest('This enquiry is closed.');
      }
      const yearId = academicYearId ? await yearFor(tx, academicYearId) : undefined;
      await tx
        .update(enquiry)
        .set({
          ...fields,
          ...(yearId ? { academicYearId: yearId } : {}),
          ...(fields.siblingStudentId !== undefined
            ? { siblingInSchool: !!fields.siblingStudentId }
            : {}),
          deleteAfter: deleteAfter(),
          ...stamp(req, 'update'),
        })
        .where(eq(enquiry.id, id));
      if (children) {
        await checkClasses(
          tx,
          children.map((c) => c.classId),
        );
        const existing = await tx
          .select({ id: enquiryChild.id, studentId: enquiryChild.studentId })
          .from(enquiryChild)
          .where(eq(enquiryChild.enquiryId, id));
        const kept = new Set(children.flatMap((c) => (c.id ? [c.id] : [])));
        if (existing.some((c) => !kept.has(c.id))) {
          throw badRequest(
            'A child cannot be removed from an enquiry. Mark it not joining instead.',
          );
        }
        for (const { id: childId, ...c } of children) {
          if (childId) {
            await tx
              .update(enquiryChild)
              .set({ ...c, ...stamp(req, 'update') })
              .where(eq(enquiryChild.id, childId));
          } else {
            await tx.insert(enquiryChild).values({
              ...c,
              schoolId: authOf(req).schoolId,
              enquiryId: id,
              ...stamp(req, 'create'),
            });
          }
        }
      }
      await audit(tx, req, 'update', 'enquiry', id, { ...fields, children: children?.length });
      return detail(tx, req, id);
    });
  });

  /** Send to the principal (again, after more information was asked for). */
  app.post('/enquiries/:id/send', { preHandler: OFFICE }, async (req) => {
    const { id } = idParam.parse(req.params);
    const note = z
      .object({ note: z.string().trim().max(500).optional() })
      .parse(req.body ?? {}).note;
    return inSchool(app, req, async (tx) => {
      const e = await findEnquiry(tx, id);
      if (e.status !== 'new' && e.status !== 'more_info') {
        throw badRequest('Only a new enquiry, or one needing more information, can be sent.');
      }
      await tx
        .update(enquiry)
        .set({ status: 'with_principal', deleteAfter: deleteAfter(), ...stamp(req, 'update') })
        .where(eq(enquiry.id, id));
      await event(tx, req, id, 'sent', note);
      return detail(tx, req, id);
    });
  });

  /** The principal's decision. The office may also close an enquiry as not joining. */
  app.post('/enquiries/:id/decide', { preHandler: OFFICE }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = decision.parse(req.body);
    return inSchool(app, req, async (tx) => {
      const e = await findEnquiry(tx, id);
      const approver = await canDecide(tx, req);
      if (input.decision !== 'not_joining' && !approver) {
        throw new AppError(
          403,
          'forbidden',
          'Only a principal who approves admissions can decide.',
        );
      }
      if (e.status === 'admitted' || e.status === 'not_joining') {
        throw badRequest('This enquiry is closed.');
      }
      if (input.decision === 'approved' && e.status === 'approved') {
        throw badRequest('This enquiry is already approved.');
      }
      if (input.decision === 'more_info' && !input.note) {
        throw badRequest('Say what more information is needed.');
      }
      await tx
        .update(enquiry)
        .set({
          status: input.decision,
          decidedBy: authOf(req).userId,
          decidedAt: new Date(),
          decisionNote: input.note ?? null,
          deleteAfter: deleteAfter(),
          ...stamp(req, 'update'),
        })
        .where(eq(enquiry.id, id));
      await event(tx, req, id, input.decision, input.note);
      await audit(
        tx,
        req,
        input.decision === 'approved' ? 'approve' : 'update',
        'enquiry',
        id,
        input,
      );
      return detail(tx, req, id);
    });
  });

  app.post('/enquiries/:id/notes', { preHandler: OFFICE }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { note } = z.object({ note: z.string().trim().min(1).max(500) }).parse(req.body);
    return inSchool(app, req, async (tx) => {
      await findEnquiry(tx, id);
      await event(tx, req, id, 'note', note);
      await tx
        .update(enquiry)
        .set({ deleteAfter: deleteAfter(), ...stamp(req, 'update') })
        .where(eq(enquiry.id, id));
      return detail(tx, req, id);
    });
  });

  /** For the Add student form: an approved child, with the parent, to fill the form in. */
  app.get('/enquiry-children/:id', { preHandler: OFFICE }, async (req) => {
    const { id } = idParam.parse(req.params);
    return inSchool(app, req, async (tx) => {
      const [c] = await tx.select().from(enquiryChild).where(eq(enquiryChild.id, id));
      if (!c) throw notFound('Child');
      const e = await findEnquiry(tx, c.enquiryId);
      return {
        id: c.id,
        name: c.name,
        dob: c.dob,
        gender: c.gender,
        classId: c.classId,
        currentSchool: c.currentSchool,
        studentId: c.studentId,
        enquiry: {
          id: e.id,
          enquiryNo: e.enquiryNo,
          status: e.status,
          academicYearId: e.academicYearId,
          parentName: e.parentName,
          relation: e.relation,
          mobile: e.mobile,
          email: e.email,
        },
      };
    });
  });
}

/**
 * Called when a student is added from an enquiry: the enquiry must be approved, the child
 * not yet admitted. Links both ways and closes the enquiry once every child is admitted.
 */
export async function admitFromEnquiry(
  tx: Tx,
  req: FastifyRequest,
  enquiryChildId: string,
  studentId: string,
): Promise<void> {
  const [c] = await tx.select().from(enquiryChild).where(eq(enquiryChild.id, enquiryChildId));
  if (!c) throw badRequest('That enquiry was not found.');
  const e = await findEnquiry(tx, c.enquiryId);
  if (e.status !== 'approved') throw badRequest('The principal has not approved this enquiry yet.');
  if (c.studentId) throw badRequest('This child has already been admitted.');
  await tx
    .update(enquiryChild)
    .set({ studentId, ...stamp(req, 'update') })
    .where(eq(enquiryChild.id, enquiryChildId));
  const left = await tx
    .select({ id: enquiryChild.id })
    .from(enquiryChild)
    .where(sql`${enquiryChild.enquiryId} = ${e.id} and ${enquiryChild.studentId} is null`);
  if (left.length === 0) {
    await tx
      .update(enquiry)
      .set({ status: 'admitted', deleteAfter: null, ...stamp(req, 'update') })
      .where(eq(enquiry.id, e.id));
  }
  await event(tx, req, e.id, 'admitted', c.name);
}
