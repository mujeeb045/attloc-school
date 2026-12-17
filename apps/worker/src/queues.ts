import type { PgBoss } from 'pg-boss';
import {
  applyLateFees,
  closeResolvedConcerns,
  escalateConcerns,
  grantMonthlyBundles,
  inviteLinksFrom,
  queueInvites,
  providersFrom,
  queueFallbacks,
  sendQueuedPaid,
  LogPushSender,
  purgeOldEnquiries,
  runDueDeletions,
  type FileStore,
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
  paid: 'messages.paid',
  invites: 'messages.app-invites',
  deletions: 'retention.school-deletions',
} as const;

export async function registerQueues(
  boss: PgBoss,
  db: Db,
  log: (msg: string) => void,
  seller: Seller,
  files: FileStore,
): Promise<void> {
  await boss.createQueue(QUEUES.heartbeat);

  // Schools that asked to be deleted and did not cancel within 7 days (FR-DAT-02).
  await boss.createQueue(QUEUES.deletions);
  await boss.work(QUEUES.deletions, async () => {
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const n = await runDueDeletions(db, today, files, (e) =>
      log(`file removal failed: ${String(e)}`),
    );
    if (n > 0) log(`schools erased: ${n}`);
  });
  await boss.schedule(QUEUES.deletions, '0 3 * * *', null, { tz: 'Asia/Kolkata' });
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
    // Each Pro school's message credits for the month (FR-NOT-07), once a month.
    const bundles = await grantMonthlyBundles(db, today);
    if (suspended + renewed + bundles > 0) {
      log(`billing: ${suspended} suspended, ${renewed} renewed, ${bundles} credit bundles`);
    }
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

  // WhatsApp, SMS and email every minute (CHG-05): first the WhatsApp copies of alerts that
  // no app delivered, then everything queued. Log stand-ins until the provider keys are set
  // (MESSAGING_PROVIDER=live with WHATSAPP_* / MSG91_* settings).
  const providers = providersFrom(process.env, log);
  await boss.createQueue(QUEUES.paid);
  await boss.work(QUEUES.paid, async () => {
    const copies = await queueFallbacks(db);
    // Up to 200 a minute; messages a provider could not take yet stay queued for the next run.
    const sent = await sendQueuedPaid(db, providers);
    if (copies + sent > 0) log(`paid messages: ${copies} fallbacks queued, ${sent} handled`);
  });
  await boss.schedule(QUEUES.paid, '* * * * *', null, { tz: 'Asia/Kolkata' });

  // App invitations and reminders to parents not on the app yet, mid-morning (FR-NOT-11).
  await boss.createQueue(QUEUES.invites);
  await boss.work(QUEUES.invites, async () => {
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const n = await queueInvites(db, today, inviteLinksFrom(process.env));
    if (n > 0) log(`app invitations queued: ${n}`);
  });
  await boss.schedule(QUEUES.invites, '0 10 * * *', null, { tz: 'Asia/Kolkata' });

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
