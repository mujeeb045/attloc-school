import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  admissionDocumentType,
  and,
  asc,
  eq,
  or,
  sql,
  storedFile,
  student,
  studentDocument,
  type Tx,
} from '@attloc/db';
import { newId } from '@attloc/shared';
import { ADMIN, authOf, requireRole } from '../../auth.js';
import { audit, inSchool, stamp } from '../../context.js';
import { AppError, badRequest, notFound } from '../../errors.js';
import { isIdentityPaper } from '../../identity.js';
import { idParam, isoDate, name } from '../setup/common.js';

/*
 * Admission documents (FR-STU-10, CHG-17): the school's checklist of papers, ticked as
 * received, with an optional photo or PDF scan. Scans are encrypted before storage. A
 * sensitive type (Aadhaar cards) opens for Admins only; every opening is logged.
 */

const OFFICE = requireRole(['admin', 'accountant']);
const MAX_BYTES = 5 * 1024 * 1024;

/** The starting list for a new school; each school changes it in Settings. */
const DEFAULT_TYPES: { name: string; isSensitive?: boolean; isRequired?: boolean }[] = [
  { name: 'Birth certificate', isRequired: true },
  { name: "Student's Aadhaar card", isSensitive: true },
  { name: "Father's Aadhaar card", isSensitive: true },
  { name: "Mother's Aadhaar card", isSensitive: true },
  { name: 'Address proof' },
  { name: 'Transfer certificate (TC)' },
  { name: 'Bonafide certificate' },
  { name: 'Previous mark memo' },
  { name: 'Caste certificate', isSensitive: true },
  { name: 'Passport photos' },
];

/** Accepted scans, checked by their first bytes as well as the type the browser claims. */
const SIGNATURES: Record<string, (b: Buffer) => boolean> = {
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  'application/pdf': (b) => b.subarray(0, 5).toString('latin1') === '%PDF-',
};

const typeInput = z.object({
  name: name(80),
  isSensitive: z.boolean().default(false),
  isRequired: z.boolean().default(false),
});
const typeUpdate = z
  .object({
    name: name(80),
    isSensitive: z.boolean(),
    isRequired: z.boolean(),
    status: z.enum(['active', 'off']),
  })
  .partial();
const docParams = idParam.extend({ typeId: z.uuid() });
const docUpdate = z.object({ received: z.boolean(), receivedOn: isoDate.nullable().optional() });

async function listTypes(tx: Tx, req: Parameters<typeof authOf>[0]) {
  let types = await tx
    .select()
    .from(admissionDocumentType)
    .orderBy(asc(admissionDocumentType.sortOrder));
  if (types.length === 0) {
    types = await tx
      .insert(admissionDocumentType)
      .values(
        DEFAULT_TYPES.map((t, i) => ({
          schoolId: authOf(req).schoolId,
          name: t.name,
          isSensitive: t.isSensitive ?? false,
          isRequired: t.isRequired ?? false,
          sortOrder: (i + 1) * 10,
          ...stamp(req, 'create'),
        })),
      )
      .onConflictDoNothing()
      .returning();
    types.sort((a, b) => a.sortOrder - b.sortOrder);
  }
  return types;
}

export function registerDocuments(app: FastifyInstance) {
  app.addContentTypeParser(
    Object.keys(SIGNATURES),
    { parseAs: 'buffer', bodyLimit: MAX_BYTES },
    (_req, body, done) => done(null, body),
  );

  /** Aadhaar card papers are hidden and refused while identity numbers are off. */
  const allowed = (typeName: string) => app.identityNumbers || !isIdentityPaper(typeName);
  const refuseIdentityPaper = (typeName: string) => {
    if (!allowed(typeName)) {
      throw new AppError(400, 'identity_off', 'Aadhaar papers are switched off for now.');
    }
  };

  app.get('/document-types', { preHandler: OFFICE }, async (req) =>
    (await inSchool(app, req, (tx) => listTypes(tx, req))).filter((t) => allowed(t.name)),
  );

  app.post('/document-types', { preHandler: requireRole(ADMIN) }, async (req, reply) => {
    const input = typeInput.parse(req.body);
    refuseIdentityPaper(input.name);
    const row = await inSchool(app, req, async (tx) => {
      const types = await listTypes(tx, req);
      const [created] = await tx
        .insert(admissionDocumentType)
        .values({
          ...input,
          schoolId: authOf(req).schoolId,
          sortOrder: Math.max(0, ...types.map((t) => t.sortOrder)) + 10,
          ...stamp(req, 'create'),
        })
        .returning();
      await audit(tx, req, 'create', 'admission_document_type', created!.id, input);
      return created;
    });
    return reply.code(201).send(row);
  });

  app.patch('/document-types/:id', { preHandler: requireRole(ADMIN) }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = typeUpdate.parse(req.body);
    if (input.name) refuseIdentityPaper(input.name);
    return inSchool(app, req, async (tx) => {
      const [row] = await tx
        .update(admissionDocumentType)
        .set({ ...input, ...stamp(req, 'update') })
        .where(eq(admissionDocumentType.id, id))
        .returning();
      if (!row) throw notFound('Document type');
      await audit(tx, req, 'update', 'admission_document_type', id, input);
      return row;
    });
  });

  /** The checklist for one student: every active type, plus any switched-off type in use. */
  app.get('/students/:id/documents', { preHandler: OFFICE }, async (req) => {
    const { id } = idParam.parse(req.params);
    const isAdmin = authOf(req).roles.includes('admin');
    return inSchool(app, req, async (tx) => {
      const [s] = await tx.select({ id: student.id }).from(student).where(eq(student.id, id));
      if (!s) throw notFound('Student');
      await listTypes(tx, req);
      const rows = await tx
        .select({
          typeId: admissionDocumentType.id,
          name: admissionDocumentType.name,
          isSensitive: admissionDocumentType.isSensitive,
          isRequired: admissionDocumentType.isRequired,
          received: studentDocument.received,
          receivedOn: studentDocument.receivedOn,
          fileName: storedFile.name,
          fileMime: storedFile.mime,
        })
        .from(admissionDocumentType)
        .leftJoin(
          studentDocument,
          and(
            eq(studentDocument.documentTypeId, admissionDocumentType.id),
            eq(studentDocument.studentId, id),
          ),
        )
        .leftJoin(storedFile, eq(storedFile.id, studentDocument.fileId))
        .where(
          or(eq(admissionDocumentType.status, 'active'), sql`${studentDocument.id} is not null`),
        )
        .orderBy(asc(admissionDocumentType.sortOrder));
      return rows
        .filter((r) => allowed(r.name))
        .map((r) => ({
          ...r,
          received: r.received ?? false,
          hasFile: r.fileMime !== null,
          canOpen: r.fileMime !== null && (!r.isSensitive || isAdmin),
        }));
    });
  });

  async function upsertDoc(
    tx: Tx,
    req: Parameters<typeof authOf>[0],
    studentId: string,
    typeId: string,
    values: { received: boolean; receivedOn: string | null; fileId?: string },
  ) {
    const [s] = await tx.select({ id: student.id }).from(student).where(eq(student.id, studentId));
    if (!s) throw notFound('Student');
    const [t] = await tx
      .select({ id: admissionDocumentType.id, name: admissionDocumentType.name })
      .from(admissionDocumentType)
      .where(eq(admissionDocumentType.id, typeId));
    if (!t) throw notFound('Document type');
    refuseIdentityPaper(t.name);
    await tx
      .insert(studentDocument)
      .values({
        schoolId: authOf(req).schoolId,
        studentId,
        documentTypeId: typeId,
        ...values,
        ...stamp(req, 'create'),
      })
      .onConflictDoUpdate({
        target: [studentDocument.studentId, studentDocument.documentTypeId],
        set: { ...values, ...stamp(req, 'update') },
      });
    await audit(tx, req, 'update', 'student_document', studentId, {
      typeId,
      received: values.received,
      ...(values.fileId ? { fileId: values.fileId } : {}),
    });
  }

  app.put('/students/:id/documents/:typeId', { preHandler: OFFICE }, async (req) => {
    const { id, typeId } = docParams.parse(req.params);
    const input = docUpdate.parse(req.body);
    await inSchool(app, req, (tx) =>
      upsertDoc(tx, req, id, typeId, {
        received: input.received,
        receivedOn: input.received
          ? (input.receivedOn ?? new Date().toISOString().slice(0, 10))
          : null,
      }),
    );
    return { ok: true };
  });

  /** Upload a scan (JPEG, PNG or PDF, up to 5 MB). Marks the paper as received. */
  app.put('/students/:id/documents/:typeId/file', { preHandler: OFFICE }, async (req) => {
    const { id, typeId } = docParams.parse(req.params);
    const mime = (req.headers['content-type'] ?? '').split(';')[0]!.trim();
    const bytes = req.body;
    if (!Buffer.isBuffer(bytes) || !SIGNATURES[mime]) {
      throw badRequest('Upload a photo (JPEG or PNG) or a PDF.');
    }
    if (!SIGNATURES[mime](bytes)) throw badRequest('This file is not the type it claims to be.');
    const rawName = req.headers['x-file-name'];
    const fileName = typeof rawName === 'string' ? decodeURIComponent(rawName).slice(0, 120) : null;
    const auth = authOf(req);
    if (!app.identityNumbers) {
      // Check before the scan is stored, not only inside the transaction.
      const [t] = await inSchool(app, req, (tx) =>
        tx
          .select({ name: admissionDocumentType.name })
          .from(admissionDocumentType)
          .where(eq(admissionDocumentType.id, typeId)),
      );
      if (t) refuseIdentityPaper(t.name);
    }
    const fileId = newId();
    const key = `${auth.schoolId}/student-documents/${fileId}`;
    await app.fileStore.put(key, app.cipher.encryptBytes(bytes));
    await inSchool(app, req, async (tx) => {
      await tx.insert(storedFile).values({
        id: fileId,
        schoolId: auth.schoolId,
        kind: 'student_document',
        storageKey: key,
        name: fileName,
        mime,
        sizeBytes: bytes.length,
        checksum: createHash('sha256').update(bytes).digest('hex'),
        ...stamp(req, 'create'),
      });
      const [existing] = await tx
        .select({ receivedOn: studentDocument.receivedOn })
        .from(studentDocument)
        .where(and(eq(studentDocument.studentId, id), eq(studentDocument.documentTypeId, typeId)));
      await upsertDoc(tx, req, id, typeId, {
        received: true,
        receivedOn: existing?.receivedOn ?? new Date().toISOString().slice(0, 10),
        fileId,
      });
    });
    return { ok: true };
  });

  /** Open a scan. Sensitive papers: Admins only. Every opening is logged. */
  app.get('/students/:id/documents/:typeId/file', { preHandler: OFFICE }, async (req, reply) => {
    const { id, typeId } = docParams.parse(req.params);
    const auth = authOf(req);
    const file = await inSchool(app, req, async (tx) => {
      const [row] = await tx
        .select({
          isSensitive: admissionDocumentType.isSensitive,
          storageKey: storedFile.storageKey,
          mime: storedFile.mime,
          name: storedFile.name,
        })
        .from(studentDocument)
        .innerJoin(
          admissionDocumentType,
          eq(admissionDocumentType.id, studentDocument.documentTypeId),
        )
        .innerJoin(storedFile, eq(storedFile.id, studentDocument.fileId))
        .where(and(eq(studentDocument.studentId, id), eq(studentDocument.documentTypeId, typeId)));
      if (!row) throw notFound('Document');
      if (row.isSensitive && !auth.roles.includes('admin')) {
        throw new AppError(403, 'forbidden', 'Only an Admin can open this document.');
      }
      await audit(tx, req, 'view_document', 'student', id, { typeId });
      return row;
    });
    const bytes = app.cipher.decryptBytes(await app.fileStore.get(file.storageKey));
    return reply
      .header('content-type', file.mime)
      .header('cache-control', 'no-store')
      .header('x-content-type-options', 'nosniff')
      .header(
        'content-disposition',
        `inline; filename="${(file.name ?? 'document').replace(/[^\w.\- ]/g, '_')}"`,
      )
      .send(bytes);
  });
}
