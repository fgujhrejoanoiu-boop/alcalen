import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch12PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const onlineRepSchema = z.object({
  repId: z.string().trim().min(1).max(64),
  presenceState: z.enum(["ONLINE", "BUSY", "OFFLINE"]),
  activeCalls: z.number().int().min(0).max(50),
});

const liveInstantCallQueueCreateSchema = z.object({
  leadId: z.string().min(1).max(128),
  r38QualificationScore: z.number().min(0).max(100),
  onlineReps: z
    .array(onlineRepSchema)
    .max(50)
    .refine((v) => new Set(v.map((rep) => rep.repId)).size === v.length, "Duplicate representative"),
  callConsentBannerAccepted: z.boolean(),
  connectLatencySec: z.number().min(0).max(300).default(8.4),
  pickupRatePct: z.number().min(0).max(100).default(74),
  r26LeadRef: z.string().min(1).max(128).default("r26_lead_default"),
  r05PresenceChannel: z.string().min(1).max(128).default("r05:presence:sales-instant"),
  idempotencyKey: z.string().min(4).optional(),
  queueNodes: z.array(z.string()).optional(),
  queueEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const liveInstantCallQueueUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z
    .enum(["ACTIVE", "RINGING", "CONNECTED", "SLOT_BOOK_FALLBACK", "COMPLETED", "CANCELLED"])
    .optional(),
  callConsentBannerAccepted: z.literal(false).optional(),
  connectLatencySec: z.number().min(0).max(300).optional(),
  pickupRatePct: z.number().min(0).max(100).optional(),
});

type OnlineRepPresence = z.infer<typeof onlineRepSchema>;
type LiveInstantCallQueueCreateInput = z.infer<typeof liveInstantCallQueueCreateSchema>;
type LiveInstantCallQueueUpdateInput = z.infer<typeof liveInstantCallQueueUpdateSchema>;

interface LiveInstantCallQueuePrismaDeps {
  prisma: Pick<AlcalenBatch12PrismaClient, "alcalenLiveInstantCallQueueF59" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface InstantCallQueueDecision {
  assignedRepId: string | null;
  r27RoomId: string | null;
  queueAction: "RING_REP_AND_MINT_R27_ROOM" | "INSTANT_SLOT_BOOK_FALLBACK" | "CONSENT_REQUIRED";
  instantSlotBookFallbackActive: boolean;
  callConsentBannerVerified: boolean;
  connectSlaMet: boolean;
  pickupKpiMet: boolean;
  fallbackSlotUrl: string | null;
}

function dispatchInstantCallQueue(input: {
  leadId: string;
  r38QualificationScore: number;
  onlineReps: readonly OnlineRepPresence[];
  callConsentBannerAccepted: boolean;
  connectLatencySec: number;
  pickupRatePct: number;
}): InstantCallQueueDecision {
  const connectSlaMet = input.connectLatencySec < 20;
  const pickupKpiMet = input.pickupRatePct >= 65;

  if (!input.callConsentBannerAccepted) {
    return {
      assignedRepId: null,
      r27RoomId: null,
      queueAction: "CONSENT_REQUIRED",
      instantSlotBookFallbackActive: true,
      callConsentBannerVerified: false,
      connectSlaMet,
      pickupKpiMet,
      fallbackSlotUrl: `https://cal.alcalen.app/instant-slot/${encodeURIComponent(input.leadId)}`,
    };
  }

  const onlineCandidates = [...input.onlineReps]
    .filter((rep) => rep.presenceState === "ONLINE")
    .sort((a, b) => a.activeCalls - b.activeCalls || a.repId.localeCompare(b.repId));

  const selectedRep = onlineCandidates[0] ?? null;
  if (!selectedRep) {
    return {
      assignedRepId: null,
      r27RoomId: null,
      queueAction: "INSTANT_SLOT_BOOK_FALLBACK",
      instantSlotBookFallbackActive: true,
      callConsentBannerVerified: true,
      connectSlaMet,
      pickupKpiMet,
      fallbackSlotUrl: `https://cal.alcalen.app/instant-slot/${encodeURIComponent(input.leadId)}`,
    };
  }

  return {
    assignedRepId: selectedRep.repId,
    r27RoomId: `r27_instant_${input.leadId}_${selectedRep.repId}`,
    queueAction: "RING_REP_AND_MINT_R27_ROOM",
    instantSlotBookFallbackActive: false,
    callConsentBannerVerified: true,
    connectSlaMet,
    pickupKpiMet,
    fallbackSlotUrl: null,
  };
}

class CallRepository extends PrismaAlcalenStateRepository {
  override async updateWithOptimisticLock(
    params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
  ) {
    const prior = await this.findActiveById(params.tenantId, params.id);
    if (!prior) return { updated: false, reason: "NOT_FOUND" } as const;
    const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
    if (
      prior.version !== params.expectedVersion ||
      prior.status === "CANCELLED" ||
      prior.status === "COMPLETED"
    )
      return conflict;
    if (params.payload.callConsentBannerAccepted === false || params.status === "CANCELLED")
      return super.updateWithOptimisticLock({
        ...params,
        status: "CANCELLED",
        payload: {
          assignedRepId: null,
          r27RoomId: null,
          callConsentBannerAccepted: false,
          callConsentBannerVerified: false,
          queueAction: "CONSENT_REQUIRED",
          fallbackSlotUrl: null,
          queueDigest: null,
          onlineReps: [],
          r27InstantJoinAttestation: null,
          instantSlotBookFallbackActive: false,
        },
      });
    const old = JSON.parse(prior.payloadJson);
    if (
      (params.status === "CONNECTED" || params.status === "RINGING") &&
      (!old.callConsentBannerVerified || !old.assignedRepId)
    )
      return conflict;
    if (params.status === "COMPLETED") {
      if (prior.status !== "CONNECTED") return conflict;
      return super.updateWithOptimisticLock({
        ...params,
        payload: {
          ...params.payload,
          assignedRepId: null,
          onlineReps: [],
          r27RoomId: null,
          r27InstantJoinAttestation: null,
          queueDigest: null,
          queueAction: "COMPLETED",
        },
      });
    }
    const responseSeconds = params.payload.connectLatencySec ?? old.connectLatencySec;
    const pickupRate = params.payload.pickupRatePct ?? old.pickupRatePct;
    return super.updateWithOptimisticLock({
      ...params,
      payload: {
        ...params.payload,
        connectSlaMet: Number(responseSeconds) < 20,
        pickupKpiMet: Number(pickupRate) >= 65,
      },
    });
  }
}

function createLiveInstantCallQueuePrismaRouteHandlers(deps: LiveInstantCallQueuePrismaDeps) {
  const repository = new CallRepository(
    "R18-F59",
    deps.prisma.alcalenLiveInstantCallQueueF59,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<LiveInstantCallQueueCreateInput, LiveInstantCallQueueUpdateInput>({
    featureId: "R18-F59",
    eventType: "com.meridian.r18.live_instant_call_queue_talk_now.v1",
    routePath: "/api/v2/alcalen/live-instant-call-queue-talk-now",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: liveInstantCallQueueCreateSchema,
    updateSchema: liveInstantCallQueueUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.queueNodes && input.queueEdges ? { nodes: input.queueNodes, edges: input.queueEdges } : null,
    computeDomainPayload: (input, actor) => {
      const decision = dispatchInstantCallQueue({
        leadId: input.leadId,
        r38QualificationScore: input.r38QualificationScore,
        onlineReps: input.onlineReps,
        callConsentBannerAccepted: input.callConsentBannerAccepted,
        connectLatencySec: input.connectLatencySec,
        pickupRatePct: input.pickupRatePct,
      });
      const canonical = `${actor.tenantId}|${input.leadId}|${decision.assignedRepId ?? "fallback"}|${decision.r27RoomId ?? "no_room"}|${decision.queueAction}`;
      const queueDigest = createHash("sha256").update(canonical).digest("hex");
      const r27InstantJoinAttestation = createHmac("sha256", deps.signingSecret)
        .update(canonical)
        .digest("hex");

      return {
        leadId: input.leadId,
        r38QualificationScore: input.r38QualificationScore,
        onlineReps: input.onlineReps,
        callConsentBannerAccepted: input.callConsentBannerAccepted,
        connectLatencySec: input.connectLatencySec,
        pickupRatePct: input.pickupRatePct,
        r26LeadRef: input.r26LeadRef,
        r05PresenceChannel: input.r05PresenceChannel,
        assignedRepId: decision.assignedRepId,
        r27RoomId: decision.r27RoomId,
        queueAction: decision.queueAction,
        instantSlotBookFallbackActive: decision.instantSlotBookFallbackActive,
        callConsentBannerVerified: decision.callConsentBannerVerified,
        connectSlaMet: decision.connectSlaMet,
        pickupKpiMet: decision.pickupKpiMet,
        fallbackSlotUrl: decision.fallbackSlotUrl,
        queueDigest,
        r27InstantJoinAttestation: decision.r27RoomId ? r27InstantJoinAttestation : null,
      };
    },
  });
}

export {
  createLiveInstantCallQueuePrismaRouteHandlers,
  dispatchInstantCallQueue,
  liveInstantCallQueueCreateSchema,
  liveInstantCallQueueUpdateSchema,
};
export type {
  InstantCallQueueDecision,
  LiveInstantCallQueueCreateInput,
  LiveInstantCallQueuePrismaDeps,
  LiveInstantCallQueueUpdateInput,
  OnlineRepPresence,
};
