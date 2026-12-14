import type { PgBoss } from 'pg-boss';
import { runDueRollovers, type Db } from '@attloc/db';

/**
 * Every background job type lives here so the API (which sends) and the worker (which runs)
 * agree on names. Fee reminders, absence alerts and message sending join in WBS 1.4.4 to 1.4.6.
 */
export const QUEUES = {
  heartbeat: 'system.heartbeat',
  yearRollover: 'school.year-rollover',
} as const;

export async function registerQueues(
  boss: PgBoss,
  db: Db,
  log: (msg: string) => void,
): Promise<void> {
  await boss.createQueue(QUEUES.heartbeat);
  await boss.work(QUEUES.heartbeat, async () => {
    log('heartbeat');
  });
  // Every 15 minutes, in India time, so a stuck worker shows up in monitoring (WBS 1.5.3).
  await boss.schedule(QUEUES.heartbeat, '*/15 * * * *', null, { tz: 'Asia/Kolkata' });

  // Confirmed year rollovers start on the new year's first day, just after midnight in India.
  await boss.createQueue(QUEUES.yearRollover);
  await boss.work(QUEUES.yearRollover, async () => {
    const ran = await runDueRollovers(db, log);
    if (ran > 0) log(`year rollovers run: ${ran}`);
  });
  await boss.schedule(QUEUES.yearRollover, '15 0 * * *', null, { tz: 'Asia/Kolkata' });
}
