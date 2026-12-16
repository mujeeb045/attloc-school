import type { FastifyInstance } from 'fastify';
import { registerConcerns } from './concerns.js';
import { registerInvites } from './invites.js';
import { registerNotices } from './notices.js';
import { registerMessageSettings } from './settings.js';

/** Notices, the inbox and (later) alerts and message settings (WBS 1.4.6). */
export async function messageRoutes(app: FastifyInstance): Promise<void> {
  registerNotices(app);
  registerMessageSettings(app);
  registerConcerns(app);
  registerInvites(app);
}
