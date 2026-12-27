import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authOf, requireRole } from '../../auth.js';
import { AppError } from '../../errors.js';
import { acceptUploads, saveUpload } from '../../uploads.js';

/** Upload a file to attach to something next (see src/uploads.ts). */
export async function uploadRoutes(app: FastifyInstance) {
  acceptUploads(app);
  app.post(
    '/uploads',
    { preHandler: requireRole(['admin', 'accountant', 'teacher', 'parent']) },
    async (req, reply) => {
      const { kind } = z
        .object({ kind: z.enum(['attachment', 'photo', 'leave_document', 'logo']) })
        .parse(req.query);
      if (kind === 'logo' && !authOf(req).roles.includes('admin')) {
        throw new AppError(403, 'forbidden', 'Only an Admin can change the school logo.');
      }
      const images = ['image/jpeg', 'image/png'];
      const fileId = await saveUpload(
        app,
        req,
        kind,
        kind === 'logo' || kind === 'photo' ? images : undefined,
      );
      return reply.code(201).send({ fileId });
    },
  );
}
