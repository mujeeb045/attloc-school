import type { FastifyInstance } from 'fastify';
import { classRoutes } from './classes.routes.js';
import { holidayRoutes } from './holidays.routes.js';
import { schoolRoutes } from './school.routes.js';
import { subjectRoutes } from './subjects.routes.js';
import { yearRoutes } from './years.routes.js';

/** School setup, WBS 1.4.1 (FR-SET-01 to 05). Year roll-over arrives with students (1.4.3). */
export async function setupModule(app: FastifyInstance): Promise<void> {
  await app.register(schoolRoutes);
  await app.register(yearRoutes);
  await app.register(classRoutes);
  await app.register(subjectRoutes);
  await app.register(holidayRoutes);
}
