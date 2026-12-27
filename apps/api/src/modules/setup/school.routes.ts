import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { eq, school } from '@attloc/db';
import { ADMIN, authOf, requireRole, STAFF } from '../../auth.js';
import { audit, inSchool, stamp } from '../../context.js';
import { notFound } from '../../errors.js';
import { ownUpload, sendFile } from '../../uploads.js';

const optionalText = z.string().trim().max(200).nullable().optional();

/** School profile (FR-SET-01). */
const schoolProfile = z
  .object({
    name: z.string().trim().min(2).max(150),
    board: z.enum(['cbse', 'icse', 'state', 'ib', 'cambridge', 'nios', 'other']),
    boardName: optionalText,
    affiliationNo: optionalText,
    udiseCode: z
      .string()
      .regex(/^\d{11}$/, 'UDISE code has 11 digits')
      .nullable()
      .optional(),
    gstin: z
      .string()
      .regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'Not a valid GSTIN')
      .nullable()
      .optional(),
    address: z.string().trim().max(500).nullable().optional(),
    city: optionalText,
    state: optionalText,
    pincode: z
      .string()
      .regex(/^[1-9]\d{5}$/, 'PIN code has 6 digits')
      .nullable()
      .optional(),
    phone: z
      .string()
      .regex(/^[0-9+\-\s]{8,15}$/)
      .nullable()
      .optional(),
    email: z.email().nullable().optional(),
    classLabel: z.enum(['class', 'std', 'grade']),
    /** Uploaded first (POST /uploads?kind=logo); null removes the logo. */
    logoFileId: z.uuid().nullable(),
  })
  .partial()
  .refine((v) => v.board !== 'state' || v.boardName !== null, {
    message: 'Name the state board',
    path: ['boardName'],
  });

const columns = {
  id: school.id,
  name: school.name,
  slug: school.slug,
  board: school.board,
  boardName: school.boardName,
  affiliationNo: school.affiliationNo,
  udiseCode: school.udiseCode,
  gstin: school.gstin,
  address: school.address,
  city: school.city,
  state: school.state,
  pincode: school.pincode,
  phone: school.phone,
  email: school.email,
  logoFileId: school.logoFileId,
  classLabel: school.classLabel,
  status: school.status,
};

export async function schoolRoutes(app: FastifyInstance): Promise<void> {
  app.get('/school', { preHandler: requireRole(STAFF) }, async (req) => {
    const [row] = await inSchool(app, req, (tx) => tx.select(columns).from(school));
    if (!row) throw notFound('School');
    return row;
  });

  /** The logo, for everyone in the school (receipts, app header). */
  app.get('/school/logo', { preHandler: requireRole([...STAFF, 'parent']) }, async (req, reply) =>
    inSchool(app, req, async (tx) => {
      const [row] = await tx.select({ logo: school.logoFileId }).from(school);
      return sendFile(app, tx, reply, row?.logo ?? null, 'private, max-age=3600');
    }),
  );

  app.patch('/school', { preHandler: requireRole(ADMIN) }, async (req) => {
    const changes = schoolProfile.parse(req.body);
    return inSchool(app, req, async (tx) => {
      if (changes.logoFileId) {
        const [now] = await tx.select({ logo: school.logoFileId }).from(school);
        if (now?.logo !== changes.logoFileId) {
          await ownUpload(tx, authOf(req), changes.logoFileId, 'logo');
        }
      }
      const [row] = await tx
        .update(school)
        .set({ ...changes, ...stamp(req, 'update') })
        .where(eq(school.id, authOf(req).schoolId))
        .returning(columns);
      if (!row) throw notFound('School');
      await audit(tx, req, 'update', 'school', row.id, changes);
      return row;
    });
  });
}
