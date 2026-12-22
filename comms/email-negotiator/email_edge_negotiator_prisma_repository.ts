import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import type { AlcalenBatch11PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import { verifyHmacSignature } from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  AlcalenDomainInvariantError,
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const emailEdgeNegotiatorCreateSchema = z.object({
  threadId: z.string().min(1).max(128),
  senderEmail: z.string().email().max(180),
  locale: z.string().min(2).max(16).default("en-US"),
  dkimVerified: z.boolean(),
  spfVerified: z.boolean(),
  detectedTimezone: z
    .string()
    .min(1)
    .max(64)
    .refine((zone) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone: zone });
        return !/^[+-]/.test(zone);
      } catch {
        return false;
      }
    }, "Unknown time zone")
    .optional(),
  timezoneAmbiguous: z.boolean().default(false),
  proposedSlots: z
    .array(z.string().datetime())
    .min(1)
    .max(10)
    .refine((v) => new Set(v.map((d) => Date.parse(d))).size === v.length, "Duplicate instant"),
  responseLatencyMs: z.number().int().min(1).max(120_000).default(4200),
  r26ContactId: z.string().trim().min(1).max(64).optional(),
  r38ModelProfile: z.string().min(1).max(64).default("r38-negotiator-v2"),
  idempotencyKey: z.string().min(4).optional(),
  ingress: z
    .object({ issuedAt: z.number().int().positive().safe(), signature: z.string().regex(/^[a-f0-9]{64}$/) })
    .strict()
    .optional(),
  negotiationNodes: z.array(z.string()).optional(),
  negotiationEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const emailEdgeNegotiatorUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "QUARANTINED", "DEGRADED_FALLBACK"]).optional(),
  timezoneAmbiguous: z.never().optional(),
  responseLatencyMs: z.never().optional(),
});

type EmailEdgeNegotiatorCreateInput = z.infer<typeof emailEdgeNegotiatorCreateSchema>;
type EmailEdgeNegotiatorUpdateInput = z.infer<typeof emailEdgeNegotiatorUpdateSchema>;

interface EmailEdgeNegotiatorPrismaDeps {
  prisma: Pick<AlcalenBatch11PrismaClient, "alcalenEmailEdgeNegotiatorF51" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface EmailNegotiationDecision {
  senderAuthenticated: boolean;
  clarifyLinkRequired: boolean;
  clarifyUrl: string | null;
  selectedSlot: string | null;
  slaWithin15sEmail: boolean;
  replyAction: "SEND_AI_REPLY" | "SEND_TZ_CLARIFY_LINK" | "QUARANTINE_UNVERIFIED_SENDER";
}

function evaluateEmailEdgeNegotiation(input: {
  threadId: string;
  dkimVerified: boolean;
  spfVerified: boolean;
  detectedTimezone?: string;
  timezoneAmbiguous: boolean;
  proposedSlots: readonly string[];
  responseLatencyMs: number;
}): EmailNegotiationDecision {
  const senderAuthenticated = input.dkimVerified && input.spfVerified;
  const slaWithin15sEmail = input.responseLatencyMs < 15_000;
  if (!senderAuthenticated) {
    return {
      senderAuthenticated: false,
      clarifyLinkRequired: false,
      clarifyUrl: null,
      selectedSlot: null,
      slaWithin15sEmail,
      replyAction: "QUARANTINE_UNVERIFIED_SENDER",
    };
  }
  const needsClarify = input.timezoneAmbiguous || !input.detectedTimezone;
  if (needsClarify) {
    return {
      senderAuthenticated: true,
      clarifyLinkRequired: true,
      clarifyUrl: `https://cal.alcalen.app/clarify-tz/${encodeURIComponent(input.threadId)}`,
      selectedSlot: null,
      slaWithin15sEmail,
      replyAction: "SEND_TZ_CLARIFY_LINK",
    };
  }
  return {
    senderAuthenticated: true,
    clarifyLinkRequired: false,
    clarifyUrl: null,
    selectedSlot: input.proposedSlots[0] ?? null,
    slaWithin15sEmail,
    replyAction: "SEND_AI_REPLY",
  };
}

function ingressPayload(tenantId: string, input: EmailEdgeNegotiatorCreateInput, issuedAt: number) {
  return JSON.stringify([
    "r25.negotiation.v1",
    tenantId,
    issuedAt,
    input.idempotencyKey,
    input.threadId,
    input.senderEmail,
    input.locale,
    input.dkimVerified,
    input.spfVerified,
    input.detectedTimezone ?? null,
    input.timezoneAmbiguous,
    input.proposedSlots,
    input.responseLatencyMs,
    input.r26ContactId ?? null,
    input.r38ModelProfile,
    input.negotiationNodes ?? [],
    input.negotiationEdges?.map((edge) => [edge.from, edge.to]) ?? [],
  ]);
}
function verifiedIngress(tenantId: string, input: EmailEdgeNegotiatorCreateInput, applicationKey: string) {
  if (!input.ingress) return false;
  const { issuedAt, signature } = input.ingress;
  const denied = () =>
    new AlcalenDomainInvariantError(403, "INVALID_INGRESS", "Mail authentication result is unavailable");
  if (!input.idempotencyKey || Math.abs(Math.floor(Date.now() / 1000) - issuedAt) > 300) throw denied();
  let value: unknown;
  try {
    value = JSON.parse(runtimeEnv.ALCALEN_R25_INGRESS_KEYS ?? "[]");
  } catch {
    throw denied();
  }
  const parsed = z
    .array(z.object({ tenantId: z.string().min(1), secret: z.string().regex(/^[a-f0-9]{64}$/) }).strict())
    .safeParse(value);
  if (!parsed.success) throw denied();
  const keys = parsed.data.filter((entry) => entry.tenantId === tenantId);
  if (
    keys.length !== 1 ||
    keys[0].secret === applicationKey ||
    keys[0].secret === runtimeEnv.CALENDSO_ENCRYPTION_KEY ||
    parsed.data.some((key) => key.tenantId !== tenantId && key.secret === keys[0].secret)
  )
    throw denied();
  if (!verifyHmacSignature(ingressPayload(tenantId, input, issuedAt), signature, keys[0].secret))
    throw denied();
  return true;
}
function createEmailEdgeNegotiatorPrismaRouteHandlers(deps: EmailEdgeNegotiatorPrismaDeps) {
  class DecisionRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      if (row.version !== params.expectedVersion || row.status === "QUARANTINED")
        return { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (params.status === "QUARANTINED")
        return super.updateWithOptimisticLock({
          ...params,
          payload: {
            senderAuthenticated: false,
            selectedSlot: null,
            replyAction: "QUARANTINE_UNVERIFIED_SENDER",
            clarifyUrl: null,
            clarifyLinkRequired: false,
            replyAttestation: null,
            threadDigest: null,
          },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new DecisionRepository(
    "R18-F51",
    deps.prisma.alcalenEmailEdgeNegotiatorF51,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<EmailEdgeNegotiatorCreateInput, EmailEdgeNegotiatorUpdateInput>({
    featureId: "R18-F51",
    eventType: "com.meridian.r18.r25_email_edge_negotiator_ai_concierge.v1",
    routePath: "/api/v2/alcalen/r25-email-edge-negotiator-ai-concierge",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: emailEdgeNegotiatorCreateSchema,
    updateSchema: emailEdgeNegotiatorUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.negotiationNodes && input.negotiationEdges
        ? { nodes: input.negotiationNodes, edges: input.negotiationEdges }
        : null,
    computeDomainPayload: (input, actor, degraded) => {
      const trusted = verifiedIngress(actor.tenantId, input, deps.signingSecret) && !degraded;
      const decision = evaluateEmailEdgeNegotiation({
        threadId: input.threadId,
        dkimVerified: trusted && input.dkimVerified,
        spfVerified: trusted && input.spfVerified,
        detectedTimezone: input.detectedTimezone,
        timezoneAmbiguous: input.timezoneAmbiguous,
        proposedSlots: input.proposedSlots,
        responseLatencyMs: input.responseLatencyMs,
      });
      const canonical = JSON.stringify([
        actor.tenantId,
        input.threadId,
        input.senderEmail,
        decision.replyAction,
        decision.selectedSlot,
        decision.clarifyUrl,
      ]);
      const threadDigest = createHash("sha256").update(canonical).digest("hex");
      const replyAttestation = createHmac("sha256", deps.signingSecret).update(canonical).digest("hex");

      return {
        threadId: input.threadId,
        senderEmail: input.senderEmail,
        locale: input.locale,
        dkimVerified: trusted && input.dkimVerified,
        spfVerified: trusted && input.spfVerified,
        detectedTimezone: input.detectedTimezone ?? null,
        timezoneAmbiguous: input.timezoneAmbiguous,
        proposedSlots: input.proposedSlots,
        responseLatencyMs: input.responseLatencyMs,
        r26ContactId: input.r26ContactId,
        r38ModelProfile: input.r38ModelProfile,
        senderAuthenticated: decision.senderAuthenticated,
        clarifyLinkRequired: decision.clarifyLinkRequired,
        clarifyUrl: decision.clarifyUrl,
        selectedSlot: decision.selectedSlot,
        slaWithin15sEmail: decision.slaWithin15sEmail,
        replyAction: decision.replyAction,
        threadDigest,
        replyAttestation: decision.senderAuthenticated ? replyAttestation : null,
      };
    },
  });
}

export {
  createEmailEdgeNegotiatorPrismaRouteHandlers,
  emailEdgeNegotiatorCreateSchema,
  emailEdgeNegotiatorUpdateSchema,
  evaluateEmailEdgeNegotiation,
  ingressPayload,
};
export type {
  EmailEdgeNegotiatorCreateInput,
  EmailEdgeNegotiatorPrismaDeps,
  EmailEdgeNegotiatorUpdateInput,
  EmailNegotiationDecision,
};
