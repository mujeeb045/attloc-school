import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { currentPlan, feeReminderRule, notificationSetting } from '@attloc/db';
import { authOf, requireRole } from '../../auth.js';
import { audit, inSchool, stamp } from '../../context.js';
import { todayIst } from '../fees/util.js';

/** Settings > Messages and alerts: absence alerts, fee reminders and their days. */
export function registerMessageSettings(app: FastifyInstance) {
  const DEFAULT_RULE = {
    daysBefore: 3,
    onDueDate: true,
    firstDaysAfter: 7,
    repeatEveryDays: 15,
    repeatMax: 3,
  };

  app.get('/message-settings', { preHandler: requireRole(['admin', 'accountant']) }, async (req) =>
    inSchool(app, req, async (tx) => {
      const [s] = await tx.select().from(notificationSetting);
      const [r] = await tx.select().from(feeReminderRule);
      const plan = await currentPlan(tx, authOf(req).schoolId, todayIst());
      return {
        /** Automatic alerts and reminders only go out on Pro (or the trial). */
        isPro: plan.isPro,
        absenceAlertOn: s?.absenceAlertOn ?? true,
        feeRemindersOn: s?.feeRemindersOn ?? true,
        absenceEscalateWhatsapp: s?.absenceEscalateWhatsapp ?? false,
        whatsappReceiptsOn: s?.whatsappReceiptsOn ?? false,
        appInvitesOn: s?.appInvitesOn ?? true,
        inviteOnAddStudent: s?.inviteOnAddStudent ?? true,
        feeReminders: r
          ? {
              daysBefore: r.daysBefore,
              onDueDate: r.onDueDate,
              firstDaysAfter: r.firstDaysAfter,
              repeatEveryDays: r.repeatEveryDays,
              repeatMax: r.repeatMax,
            }
          : DEFAULT_RULE,
      };
    }),
  );

  app.put('/message-settings', { preHandler: requireRole(['admin']) }, async (req) => {
    const input = z
      .object({
        absenceAlertOn: z.boolean(),
        feeRemindersOn: z.boolean(),
        /** WhatsApp copy (one credit) when a parent has not seen the app alert in 10 minutes. */
        absenceEscalateWhatsapp: z.boolean().default(false),
        whatsappReceiptsOn: z.boolean().default(false),
        /** App invitations (Attloc pays): on at all, and sent as soon as a parent is added. */
        appInvitesOn: z.boolean().default(true),
        inviteOnAddStudent: z.boolean().default(true),
        feeReminders: z.object({
          daysBefore: z.number().int().min(0).max(30),
          onDueDate: z.boolean(),
          firstDaysAfter: z.number().int().min(0).max(60),
          repeatEveryDays: z.number().int().min(0).max(60),
          repeatMax: z.number().int().min(0).max(10),
        }),
      })
      .parse(req.body);
    const auth = authOf(req);
    return inSchool(app, req, async (tx) => {
      const flags = {
        absenceAlertOn: input.absenceAlertOn,
        feeRemindersOn: input.feeRemindersOn,
        absenceEscalateWhatsapp: input.absenceEscalateWhatsapp,
        whatsappReceiptsOn: input.whatsappReceiptsOn,
        appInvitesOn: input.appInvitesOn,
        inviteOnAddStudent: input.inviteOnAddStudent,
      };
      await tx
        .insert(notificationSetting)
        .values({ schoolId: auth.schoolId, ...flags, ...stamp(req, 'create') })
        .onConflictDoUpdate({
          target: notificationSetting.schoolId,
          set: { ...flags, ...stamp(req, 'update') },
        });
      await tx
        .insert(feeReminderRule)
        .values({ schoolId: auth.schoolId, ...input.feeReminders, ...stamp(req, 'create') })
        .onConflictDoUpdate({
          target: feeReminderRule.schoolId,
          set: { ...input.feeReminders, ...stamp(req, 'update') },
        });
      await audit(tx, req, 'update', 'notification_setting', auth.schoolId, input);
      return input;
    });
  });
}
