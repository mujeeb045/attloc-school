import type { PgBoss } from 'pg-boss';
import {
  applyLateFees,
  closeResolvedConcerns,
  escalateConcerns,
  LogPushSender,
  purgeOldEnquiries,
  queueFeeReminders,
  renewPlans,
  runDueRollovers,
  suspendUnpaid,
  sendQueuedPush,
  type Db,
  type Seller,
} from '@attloc/db';

/**
 * Every background job type lives here so the API (which sends) and the worker (which runs)
 * agree on names. Fee reminders, absence alerts and message sending join in WBS 1.4.4 to 1.4.6.
 */
export const QUEUES = {
  heartbeat: 'system.heartbeat',
  yearRollover: 'school.year-rollover',
  enquiryPurge: 'retention.enquiry-purge',
  lateFees: 'fees.late-fees',
  push: 'messages.push',
  feeReminders: 'messages.fee-reminders',
  concerns: 'messages.concern-timers',
  billing: 'billing.renewals',
} as const;

export async function registerQueues(
  boss: PgBoss,
  db: Db,
  log: (msg: string) => void,
  seller: Seller,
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

  // Not-admitted enquiries are removed 12 months after their last change (CHG-18 retention).
  await boss.createQueue(QUEUES.enquiryPurge);
  await boss.work(QUEUES.enquiryPurge, async () => {
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const removed = await purgeOldEnquiries(db, today);
    if (removed > 0) log(`old enquiries removed: ${removed}`);
  });
  await boss.schedule(QUEUES.enquiryPurge, '30 2 * * *', null, { tz: 'Asia/Kolkata' });

  // Plans: unpaid years fall back to Free, then next year's invoices go out (FR-BIL-03).
  await boss.createQueue(QUEUES.billing);
  await boss.work(QUEUES.billing, async () => {
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const suspended = await suspendUnpaid(db, today);
    const renewed = await renewPlans(db, seller, today);
    if (suspended + renewed > 0) log(`billing: ${suspended} suspended, ${renewed} renewed`);
  });
  await boss.schedule(QUEUES.billing, '0 1 * * *', null, { tz: 'Asia/Kolkata' });

  // Late fees on overdue dues, once a night after the rollover job (FR-FEE-04).
  await boss.createQueue(QUEUES.lateFees);
  await boss.work(QUEUES.lateFees, async () => {
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const charged = await applyLateFees(db, today);
    if (charged > 0) log(`late fees charged on ${charged} dues`);
  });
  await boss.schedule(QUEUES.lateFees, '45 0 * * *', null, { tz: 'Asia/Kolkata' });

  // Push notices and alerts every minute (FR-NOT-10). Firebase replaces the log sender at
  // WBS 1.5.1, once the Firebase project and its key exist.
  const sender = new LogPushSender(log);
  await boss.createQueue(QUEUES.push);
  await boss.work(QUEUES.push, async () => {
    // Up to 500 at a time; keep going while full batches come back.
    while ((await sendQueuedPush(db, sender)) === 500);
  });
  await boss.schedule(QUEUES.push, '* * * * *', null, { tz: 'Asia/Kolkata' });

  // Fee reminders once a morning, on the school's reminder days (FR-NOT-04).
  await boss.createQueue(QUEUES.feeReminders);
  await boss.work(QUEUES.feeReminders, async () => {
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const n = await queueFeeReminders(db, today);
    if (n > 0) log(`fee reminders queued: ${n}`);
  });
  await boss.schedule(QUEUES.feeReminders, '0 9 * * *', null, { tz: 'Asia/Kolkata' });

  // Parent concerns: escalate unanswered ones, close resolved ones (FR-NOT-12).
  await boss.createQueue(QUEUES.concerns);
  await boss.work(QUEUES.concerns, async () => {
    const now = new Date();
    const up = await escalateConcerns(db, now);
    const closed = await closeResolvedConcerns(db, now);
    if (up + closed > 0) log(`concerns escalated ${up}, closed ${closed}`);
  });
  await boss.schedule(QUEUES.concerns, '*/15 * * * *', null, { tz: 'Asia/Kolkata' });
}
