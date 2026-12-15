import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  and,
  auditLog,
  creditPack,
  desc,
  eq,
  inArray,
  isNull,
  offer,
  or,
  plan,
  planPrice,
  platformAdmin,
  type Tx,
} from '@attloc/db';
import { AppError, badRequest } from '../../errors.js';
import { caller } from '../auth/routes.js';
import type { AuthService } from '../auth/service.js';
import { todayIst } from '../fees/util.js';
import { idParam, isoDate } from '../setup/common.js';

/*
 * Super Admin: Plans and offers (FR-BIL-07, CHG-15). Prices are dated rows, so a change
 * applies from a date and the old price stays on record. Every change needs a reason and a
 * one-time code sent to the Super Admin's own mobile, and is written to the audit log.
 * Owners change; support staff can only look.
 */

type PlatformRole = 'owner' | 'support';

const addDays = (d: string, n: number) =>
  new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Notice before a price rise applies (FR-BIL-07). */
export const RISE_NOTICE_DAYS = 30;

const confirm = z.object({
  challengeId: z.uuid(),
  otp: z.string().regex(/^\d{6}$/),
  reason: z.string().trim().min(3).max(500),
});

const priceInput = confirm.extend({
  planCode: z.string(),
  validFrom: isoDate,
  yearlyPricePaise: z.number().int().min(0).max(100_000_000),
  monthlyCredits: z.number().int().min(0).max(100_000),
});

const offerFields = z.object({
  code: z
    .string()
    .trim()
    .regex(/^[a-z0-9_]{3,40}$/, 'Use 3-40 small letters, digits or _'),
  name: z.string().trim().min(3).max(120),
  kind: z.enum(['percent', 'amount']),
  value: z.number().int().min(1),
  firstYearOnly: z.boolean(),
  appliesToPlans: z.array(z.string()).max(20),
  newSchoolsOnly: z.boolean(),
  couponCode: z
    .string()
    .trim()
    .regex(/^[A-Z0-9]{4,20}$/, 'Use 4-20 capital letters or digits')
    .nullable(),
  validFrom: isoDate,
  validTo: isoDate.nullable(),
  maxUses: z.number().int().min(1).nullable(),
});

const offerInput = confirm.extend(offerFields.shape);
const offerChange = confirm.extend({
  status: z.enum(['active', 'ended']).optional(),
  validTo: isoDate.nullable().optional(),
  fields: offerFields.partial().optional(),
});

const packInput = confirm.extend({
  credits: z.number().int().min(1).max(1_000_000),
  pricePaise: z.number().int().min(0).max(100_000_000),
  validityMonths: z.number().int().min(1).max(60),
  validFrom: isoDate,
});

export function platformRoutes(service: AuthService) {
  return async (app: FastifyInstance) => {
    const db = app.platformDb;

    async function roleOf(req: FastifyRequest): Promise<PlatformRole | null> {
      if (!req.session) return null;
      const [a] = await db
        .select({ role: platformAdmin.role })
        .from(platformAdmin)
        .where(eq(platformAdmin.userId, req.session.userId));
      return a?.role ?? null;
    }

    const guard = (roles: PlatformRole[]) => async (req: FastifyRequest, reply: FastifyReply) => {
      if (!req.session) {
        return reply.code(401).send({ error: 'not_signed_in', message: 'Please sign in.' });
      }
      const role = await roleOf(req);
      if (!role || !roles.includes(role)) {
        return reply
          .code(403)
          .send({ error: 'forbidden', message: 'Only Attloc Super Admins can do this.' });
      }
    };
    const view = { preHandler: guard(['owner', 'support']) };
    const change = { preHandler: guard(['owner']) };

    /** Check the code, then run the change and its audit row together. */
    async function confirmed<T>(
      req: FastifyRequest,
      input: z.infer<typeof confirm>,
      work: (
        tx: Tx,
        at: Date,
      ) => Promise<{ result: T; entity: string; entityId: string; changes: object }>,
    ): Promise<T> {
      const s = req.session!;
      const at = await service.confirmChange(s.userId, s.sessionId, input.challengeId, input.otp);
      return db.transaction(async (tx) => {
        const { result, entity, entityId, changes } = await work(tx, at);
        await tx.insert(auditLog).values({
          schoolId: null,
          actorUserId: s.userId,
          action: 'price_change',
          entity,
          entityId,
          changes: { ...changes, reason: input.reason },
          ip: req.ip,
          userAgent: req.headers['user-agent'] ?? null,
        });
        return result;
      });
    }

    /** Send a code to the Super Admin's mobile, to confirm the next change. */
    app.post('/platform/confirm-code', change, async (req) =>
      service.startConfirm(req.session!.userId, req.session!.sessionId, caller(req)),
    );

    /** Everything on the Plans and offers page, with the change history. */
    app.get('/platform/plans', view, async (req) => {
      const today = todayIst();
      const [plans, prices, packs, offers, history] = await Promise.all([
        db.select().from(plan).orderBy(plan.sortOrder),
        db.select().from(planPrice).orderBy(planPrice.planCode, desc(planPrice.validFrom)),
        db.select().from(creditPack).orderBy(creditPack.credits, desc(creditPack.validFrom)),
        db.select().from(offer).orderBy(desc(offer.createdAt)),
        db
          .select()
          .from(auditLog)
          .where(
            and(
              isNull(auditLog.schoolId),
              inArray(auditLog.entity, ['plan_price', 'offer', 'credit_pack']),
            ),
          )
          .orderBy(desc(auditLog.at))
          .limit(100),
      ]);
      const inForce = (from: string, to: string | null) => from <= today && (!to || to >= today);
      return {
        today,
        role: await roleOf(req),
        plans: plans.map((p) => ({
          ...p,
          prices: prices
            .filter((x) => x.planCode === p.code)
            .map((x) => ({ ...x, inForce: inForce(x.validFrom, x.validTo) })),
        })),
        creditPacks: packs.map((x) => ({ ...x, inForce: inForce(x.validFrom, x.validTo) })),
        offers,
        history,
      };
    });

    /**
     * A new price for a tier from a date. The price in force until then ends the day before.
     * New sign-ups and renewals from that date pay it; current schools keep theirs until renewal.
     */
    app.post('/platform/plan-prices', change, async (req, reply) => {
      const input = priceInput.parse(req.body);
      const today = todayIst();
      if (input.validFrom < today) throw badRequest('A new price can start today or later.');
      const [p] = await db.select().from(plan).where(eq(plan.code, input.planCode));
      if (!p) throw badRequest('That plan was not found.');
      const prices = await db
        .select()
        .from(planPrice)
        .where(eq(planPrice.planCode, input.planCode))
        .orderBy(desc(planPrice.validFrom));
      if (prices.some((x) => x.validFrom >= input.validFrom)) {
        throw new AppError(
          409,
          'price_set',
          'A price already starts on or after that date. Change the date, or ask for the later price to be removed.',
        );
      }
      const current = prices.find((x) => !x.validTo || x.validTo >= input.validFrom);
      if (
        current &&
        input.yearlyPricePaise > current.yearlyPricePaise &&
        input.validFrom < addDays(today, RISE_NOTICE_DAYS)
      ) {
        throw badRequest(
          `A price rise needs ${RISE_NOTICE_DAYS} days' notice to schools: start it on ${addDays(today, RISE_NOTICE_DAYS)} or later.`,
        );
      }
      const row = await confirmed(req, input, async (tx, at) => {
        if (current) {
          await tx
            .update(planPrice)
            .set({ validTo: addDays(input.validFrom, -1) })
            .where(eq(planPrice.id, current.id));
        }
        const [created] = await tx
          .insert(planPrice)
          .values({
            planCode: input.planCode,
            validFrom: input.validFrom,
            yearlyPricePaise: input.yearlyPricePaise,
            monthlyCredits: input.monthlyCredits,
            reason: input.reason,
            createdBy: req.session!.userId,
            confirmedByOtpAt: at,
          })
          .returning();
        return {
          result: created!,
          entity: 'plan_price',
          entityId: created!.id,
          changes: {
            plan: input.planCode,
            from: input.validFrom,
            before: current
              ? {
                  yearlyPricePaise: current.yearlyPricePaise,
                  monthlyCredits: current.monthlyCredits,
                }
              : null,
            after: {
              yearlyPricePaise: input.yearlyPricePaise,
              monthlyCredits: input.monthlyCredits,
            },
          },
        };
      });
      return reply.code(201).send(row);
    });

    function checkOffer(o: Partial<z.infer<typeof offerFields>>) {
      if (o.kind === 'percent' && o.value !== undefined && o.value > 90) {
        throw badRequest('A percent offer can be at most 90% off.');
      }
      if (o.validFrom && o.validTo && o.validTo < o.validFrom) {
        throw badRequest('The end date is before the start date.');
      }
    }

    app.post('/platform/offers', change, async (req, reply) => {
      const input = offerInput.parse(req.body);
      const { challengeId: _c, otp: _o, reason: _r, ...fields } = input;
      checkOffer(fields);
      const plans = await db.select({ code: plan.code }).from(plan);
      if (fields.appliesToPlans.some((c) => !plans.some((p) => p.code === c))) {
        throw badRequest('One of the plans was not found.');
      }
      const [taken] = await db
        .select({ id: offer.id })
        .from(offer)
        .where(
          fields.couponCode
            ? or(eq(offer.code, fields.code), eq(offer.couponCode, fields.couponCode))
            : eq(offer.code, fields.code),
        );
      if (taken)
        throw new AppError(409, 'offer_taken', 'That offer or coupon code is already used.');
      const row = await confirmed(req, input, async (tx) => {
        const [created] = await tx
          .insert(offer)
          .values({ ...fields, status: 'active', createdBy: req.session!.userId })
          .returning();
        return {
          result: created!,
          entity: 'offer',
          entityId: created!.id,
          changes: { created: fields },
        };
      });
      return reply.code(201).send(row);
    });

    /**
     * End an offer, or move its end date. Its terms (amount, plans, coupon) can change only
     * until a school has used it: after that the offer is locked (FR-BIL-07).
     */
    app.patch('/platform/offers/:id', change, async (req) => {
      const { id } = idParam.parse(req.params);
      const input = offerChange.parse(req.body);
      const [o] = await db.select().from(offer).where(eq(offer.id, id));
      if (!o) throw new AppError(404, 'not_found', 'Offer not found.');
      if (input.fields && Object.keys(input.fields).length > 0 && o.usedCount > 0) {
        throw new AppError(
          409,
          'offer_locked',
          'Schools have used this offer, so its terms are locked. End it and make a new one instead.',
        );
      }
      const next = { ...input.fields };
      if (input.validTo !== undefined) next.validTo = input.validTo;
      checkOffer({ ...o, ...next });
      return confirmed(req, input, async (tx) => {
        const [updated] = await tx
          .update(offer)
          .set({ ...next, ...(input.status ? { status: input.status } : {}) })
          .where(eq(offer.id, id))
          .returning();
        return {
          result: updated!,
          entity: 'offer',
          entityId: id,
          changes: { before: o, after: { ...next, status: input.status ?? o.status } },
        };
      });
    });

    /** A new top-up pack price; the same-size pack in force ends the day before. */
    app.post('/platform/credit-packs', change, async (req, reply) => {
      const input = packInput.parse(req.body);
      if (input.validFrom < todayIst()) throw badRequest('A new price can start today or later.');
      const same = await db
        .select()
        .from(creditPack)
        .where(and(eq(creditPack.credits, input.credits), eq(creditPack.status, 'active')));
      if (same.some((x) => x.validFrom >= input.validFrom)) {
        throw new AppError(
          409,
          'price_set',
          'A price for this pack already starts on or after that date.',
        );
      }
      const row = await confirmed(req, input, async (tx) => {
        const open = same.filter((x) => !x.validTo || x.validTo >= input.validFrom);
        for (const x of open) {
          await tx
            .update(creditPack)
            .set({ validTo: addDays(input.validFrom, -1) })
            .where(eq(creditPack.id, x.id));
        }
        const [created] = await tx
          .insert(creditPack)
          .values({
            credits: input.credits,
            pricePaise: input.pricePaise,
            validityMonths: input.validityMonths,
            validFrom: input.validFrom,
          })
          .returning();
        return {
          result: created!,
          entity: 'credit_pack',
          entityId: created!.id,
          changes: {
            credits: input.credits,
            before: open[0] ? { pricePaise: open[0].pricePaise } : null,
            after: { pricePaise: input.pricePaise, validityMonths: input.validityMonths },
          },
        };
      });
      return reply.code(201).send(row);
    });
  };
}
