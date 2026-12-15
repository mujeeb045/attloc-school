import type { FastifyInstance } from 'fastify';
import { registerNotices } from './notices.js';

/** Notices, the inbox and (later) alerts and message settings (WBS 1.4.6). */
export async function messageRoutes(app: FastifyInstance): Promise<void> {
  registerNotices(app);
}
