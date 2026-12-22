import { createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch13PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const CONTRACT_VERSION = "internal.core.v1";

const smsWhatsappReminderCreateSchema = z.object({
  bookingId: z.string().min(2).max(128),
  channel: z.enum(["sms", "whatsapp", "dual_failover"]),
  recipientPhoneE164: z.string().regex(/^\+[1-9]\d{7,14}$/),
  templateLocale: z.string().min(2).default("en-US"),
  offsetMinutesBefore: z.number().int().min(5).max(10080).default(60),
  optInConsentVerified: z.boolean(),
  quietHoursRespect: z.boolean().default(true),
  deliveryLatencyMs: z.number().min(0).default(310),
  idempotencyKey: z.string().min(4).optional(),
  dispatchNodes: z.array(z.string()).optional(),
  dispatchEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const smsWhatsappReminderUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "OPTED_OUT", "DEGRADED_FALLBACK"]).optional(),
  optInConsentVerified: z.literal(false).optional(),
});

type SmsWhatsappReminderCreateInput = z.infer<typeof smsWhatsappReminderCreateSchema>;
type SmsWhatsappReminderUpdateInput = z.infer<typeof smsWhatsappReminderUpdateSchema>;
type ReminderChannel = SmsWhatsappReminderCreateInput["channel"];

interface SmsWhatsappReminderPrismaDeps {
  prisma: Pick<AlcalenBatch13PrismaClient, "alcalenSmsWhatsappReminderF65" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface ReminderDispatchPlan {
  dispatchAllowed: boolean;
  primaryChannel: ReminderChannel;
  fallbackChannel: ReminderChannel;
  recipientPhoneHash: string;
  recipientPhoneMasked: string;
  slaCompliant: boolean;
  webhookSignature: string;
  contractVersion: string;
}

function resolveFallbackChannel(channel: ReminderChannel): ReminderChannel {
  if (channel === "sms") {
    return "whatsapp";
  }
  return "sms";
}

function maskPhoneLastFour(phoneE164: string): string {
  const digits = phoneE164.replace(/\D/g, "");
  const lastFour = digits.slice(-4);
  return `***${lastFour}`;
}

function planReminderDispatch(input: {
  tenantId: string;
  bookingId: string;
  channel: ReminderChannel;
  recipientPhoneE164: string;
  templateLocale: string;
  offsetMinutesBefore: number;
  optInConsentVerified: boolean;
  quietHoursRespect: boolean;
  deliveryLatencyMs: number;
  signingSecret: string;
}): ReminderDispatchPlan {
  const recipientPhoneHash = createHmac("sha256", input.signingSecret)
    .update(`${input.tenantId}|${input.recipientPhoneE164}`)
    .digest("hex");
  const recipientPhoneMasked = maskPhoneLastFour(input.recipientPhoneE164);
  const dispatchAllowed = input.optInConsentVerified;
  const fallbackChannel = resolveFallbackChannel(input.channel);
  const slaCompliant = input.deliveryLatencyMs <= 3000;
  const canonical = [
    CONTRACT_VERSION,
    input.tenantId,
    input.bookingId,
    input.channel,
    fallbackChannel,
    recipientPhoneHash,
    input.templateLocale,
    String(input.offsetMinutesBefore),
    String(dispatchAllowed),
    String(input.quietHoursRespect),
    String(slaCompliant),
  ].join("|");
  const webhookSignature = createHmac("sha256", input.signingSecret).update(canonical).digest("hex");

  return {
    dispatchAllowed,
    primaryChannel: input.channel,
    fallbackChannel,
    recipientPhoneHash,
    recipientPhoneMasked,
    slaCompliant,
    webhookSignature,
    contractVersion: CONTRACT_VERSION,
  };
}

function createSmsWhatsappReminderPrismaRouteHandlers(deps: SmsWhatsappReminderPrismaDeps) {
  class Reminders extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const prior = await this.findActiveById(params.tenantId, params.id);
      if (!prior) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (prior.version !== params.expectedVersion || prior.status === "OPTED_OUT") return conflict;
      if (params.status === "OPTED_OUT" || params.payload.optInConsentVerified === false)
        return super.updateWithOptimisticLock({
          ...params,
          status: "OPTED_OUT",
          payload: {
            optInConsentVerified: false,
            dispatchAllowed: false,
            dispatchRequested: false,
            webhookSignature: null,
            recipientPhoneHash: null,
            recipientPhoneMasked: null,
            fallbackChannel: null,
          },
        });
      if (!JSON.parse(prior.payloadJson).optInConsentVerified) return conflict;
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new Reminders(
    "R18-F65",
    deps.prisma.alcalenSmsWhatsappReminderF65,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<SmsWhatsappReminderCreateInput, SmsWhatsappReminderUpdateInput>({
    featureId: "R18-F65",
    eventType: "com.meridian.r18.multi_channel_sms_whatsapp_reminders.v1",
    routePath: "/api/v2/alcalen/multi-channel-sms-whatsapp-reminders",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: smsWhatsappReminderCreateSchema,
    updateSchema: smsWhatsappReminderUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.dispatchNodes && input.dispatchEdges
        ? { nodes: input.dispatchNodes, edges: input.dispatchEdges }
        : null,
    computeDomainPayload: (input, actor) => {
      const plan = planReminderDispatch({
        tenantId: actor.tenantId,
        bookingId: input.bookingId,
        channel: input.channel,
        recipientPhoneE164: input.recipientPhoneE164,
        templateLocale: input.templateLocale,
        offsetMinutesBefore: input.offsetMinutesBefore,
        optInConsentVerified: input.optInConsentVerified,
        quietHoursRespect: input.quietHoursRespect,
        deliveryLatencyMs: input.deliveryLatencyMs,
        signingSecret: deps.signingSecret,
      });

      return {
        contractVersion: plan.contractVersion,
        bookingId: input.bookingId,
        channel: plan.primaryChannel,
        fallbackChannel: plan.fallbackChannel,
        recipientPhoneHash: plan.recipientPhoneHash,
        recipientPhoneMasked: plan.recipientPhoneMasked,
        templateLocale: input.templateLocale,
        offsetMinutesBefore: input.offsetMinutesBefore,
        optInConsentVerified: input.optInConsentVerified,
        dispatchRequested: plan.dispatchAllowed,
        dispatchAllowed: false,
        consentAttested: false,
        quietHoursRespect: input.quietHoursRespect,
        deliveryLatencyMs: input.deliveryLatencyMs,
        slaCompliant: plan.slaCompliant,
        webhookSignature: plan.webhookSignature,
      };
    },
  });
}

export {
  createSmsWhatsappReminderPrismaRouteHandlers,
  planReminderDispatch,
  smsWhatsappReminderCreateSchema,
  smsWhatsappReminderUpdateSchema,
};
export type {
  ReminderChannel,
  ReminderDispatchPlan,
  SmsWhatsappReminderCreateInput,
  SmsWhatsappReminderPrismaDeps,
  SmsWhatsappReminderUpdateInput,
};
