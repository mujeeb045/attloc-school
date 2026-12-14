import type { PgBoss } from 'pg-boss';

/**
 * Every background job type lives here so the API (which sends) and the worker (which runs)
 * agree on names. Fee reminders, absence alerts and message sending join in WBS 1.4.4 to 1.4.6.
 */
export const QUEUES = {
  heartbeat: 'system.heartbeat',
} as const;

export async function registerQueues(boss: PgBoss, log: (msg: string) => void): Promise<void> {
  await boss.createQueue(QUEUES.heartbeat);
  await boss.work(QUEUES.heartbeat, async () => {
    log('heartbeat');
  });
  // Every 15 minutes, in India time, so a stuck worker shows up in monitoring (WBS 1.5.3).
  await boss.schedule(QUEUES.heartbeat, '*/15 * * * *', null, { tz: 'Asia/Kolkata' });
}
