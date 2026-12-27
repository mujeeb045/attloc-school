import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { and, eq, storedFile, type Tx } from '@attloc/db';
import { newId } from '@attloc/shared';
import { authOf, type Auth } from './auth.js';
import { inSchool, stamp } from './context.js';
import { badRequest } from './errors.js';

/*
 * Small files people attach: a notice's attachment (FR-NOT-01), a concern photo
 * (FR-NOT-12), a leave note (FR-ATT-07/08) and the school logo (FR-SET-01). The browser or
 * app uploads first and gets a file id, then sends that id with the notice, concern or
 * request. Files are encrypted before storage; each owner's route decides who may open one.
 */

export const UPLOAD_MAX_BYTES = 5 * 1024 * 1024;

/** Accepted files, checked by their first bytes as well as the type the client claims. */
export const UPLOAD_TYPES: Record<string, (b: Buffer) => boolean> = {
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  'application/pdf': (b) => b.subarray(0, 5).toString('latin1') === '%PDF-',
};

export type UploadKind = 'attachment' | 'photo' | 'leave_document' | 'logo';

/** Lets a route plugin take raw JPEG, PNG or PDF bodies. */
export function acceptUploads(app: FastifyInstance) {
  app.addContentTypeParser(
    Object.keys(UPLOAD_TYPES),
    { parseAs: 'buffer', bodyLimit: UPLOAD_MAX_BYTES },
    (_req, body, done) => done(null, body),
  );
}

/** Check, encrypt and store an uploaded body; returns the new file id. */
export async function saveUpload(
  app: FastifyInstance,
  req: FastifyRequest,
  kind: UploadKind,
  allowed: string[] = Object.keys(UPLOAD_TYPES),
): Promise<string> {
  const mime = (req.headers['content-type'] ?? '').split(';')[0]!.trim();
  const bytes = req.body;
  if (!Buffer.isBuffer(bytes) || !allowed.includes(mime) || !UPLOAD_TYPES[mime]) {
    throw badRequest(
      allowed.includes('application/pdf')
        ? 'Upload a photo (JPEG or PNG) or a PDF, up to 5 MB.'
        : 'Upload a photo (JPEG or PNG), up to 5 MB.',
    );
  }
  if (!UPLOAD_TYPES[mime](bytes)) throw badRequest('This file is not the type it claims to be.');
  const rawName = req.headers['x-file-name'];
  const name = typeof rawName === 'string' ? decodeURIComponent(rawName).slice(0, 120) : null;
  const auth = authOf(req);
  const fileId = newId();
  const key = `${auth.schoolId}/${kind}/${fileId}`;
  await app.fileStore.put(key, app.cipher.encryptBytes(bytes));
  await inSchool(app, req, (tx) =>
    tx.insert(storedFile).values({
      id: fileId,
      schoolId: auth.schoolId,
      kind,
      storageKey: key,
      name,
      mime,
      sizeBytes: bytes.length,
      checksum: createHash('sha256').update(bytes).digest('hex'),
      ...stamp(req, 'create'),
    }),
  );
  return fileId;
}

/** A file id sent with a notice, concern or request must be the sender's own upload. */
export async function ownUpload(tx: Tx, auth: Auth, fileId: string, kind: UploadKind) {
  const [f] = await tx
    .select({ id: storedFile.id })
    .from(storedFile)
    .where(
      and(
        eq(storedFile.id, fileId),
        eq(storedFile.kind, kind),
        eq(storedFile.createdBy, auth.userId),
      ),
    );
  if (!f) throw badRequest('That file was not found. Please upload it again.');
}

/** How long a file link for the Android app works (it opens the file in the phone's viewer). */
export const FILE_LINK_MINUTES = 5;

/**
 * Send a stored file to someone the caller's route has already allowed. With ?link=1 the
 * answer is instead a short-lived link that opens the file without signing in, for the
 * Android app to hand to the phone's own viewer.
 */
export async function sendFile(
  app: FastifyInstance,
  tx: Tx,
  reply: FastifyReply,
  fileId: string | null,
  cache = 'private, no-store',
) {
  const [f] = fileId ? await tx.select().from(storedFile).where(eq(storedFile.id, fileId)) : [];
  if (!f) return reply.code(404).send({ error: 'not_found', message: 'No file.' });
  if ((reply.request.query as { link?: string } | undefined)?.link === '1') {
    const exp = Date.now() + FILE_LINK_MINUTES * 60_000;
    const token = app.cipher
      .encryptBytes(Buffer.from(`${f.schoolId}|${f.id}|${exp}`))
      .toString('base64url');
    return { url: `/v1/public/files?t=${token}`, mime: f.mime };
  }
  return streamFile(app, reply, f, cache);
}

async function streamFile(
  app: FastifyInstance,
  reply: FastifyReply,
  f: typeof storedFile.$inferSelect,
  cache: string,
) {
  const bytes = app.cipher.decryptBytes(await app.fileStore.get(f.storageKey));
  return reply
    .header('content-type', f.mime)
    .header('cache-control', cache)
    .header('x-content-type-options', 'nosniff')
    .header(
      'content-disposition',
      `inline; filename="${(f.name ?? 'file').replace(/[^\w.\- ]/g, '_')}"`,
    )
    .send(bytes);
}

/** Open a file from a short-lived link made by sendFile (no sign-in; the link is the key). */
export async function publicFileRoutes(app: FastifyInstance) {
  app.get('/public/files', async (req, reply) => {
    const token = String((req.query as { t?: string }).t ?? '');
    let parts: string[];
    try {
      parts = app.cipher.decryptBytes(Buffer.from(token, 'base64url')).toString().split('|');
    } catch {
      return reply.code(404).send({ error: 'not_found', message: 'This link is not valid.' });
    }
    const [schoolId, fileId, exp] = parts;
    if (!schoolId || !fileId || !(Number(exp) > Date.now())) {
      return reply.code(410).send({ error: 'expired', message: 'This link has expired.' });
    }
    const [f] = await app.platformDb
      .select()
      .from(storedFile)
      .where(and(eq(storedFile.id, fileId), eq(storedFile.schoolId, schoolId)));
    if (!f) return reply.code(404).send({ error: 'not_found', message: 'No file.' });
    return streamFile(app, reply, f, 'private, no-store');
  });
}
