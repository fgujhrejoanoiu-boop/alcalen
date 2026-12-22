import { createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch11PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  type PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";
import { ErasingStateRepository } from "../booking-holds/erase";

const candidateSlotSchema = z
  .object({
    startIso: z.string().datetime(),
    endIso: z.string().datetime(),
    rank: z.number().int().min(1).max(100).optional(),
  })
  .refine((v) => Date.parse(v.startIso) < Date.parse(v.endIso), "Invalid candidate range");

const busyWindowSchema = z
  .object({
    startIso: z.string().datetime(),
    endIso: z.string().datetime(),
  })
  .refine((v) => Date.parse(v.startIso) < Date.parse(v.endIso), "Invalid busy interval");

const dynamicCalendarOverlayCreateSchema = z.object({
  provider: z.enum(["google", "microsoft", "anon_ics"]),
  hostCalendarId: z.string().min(1).max(180),
  zeroStorageReadOnly: z.literal(true).default(true),
  overlayLoadLatencyMs: z.number().int().min(1).max(60_000).default(140),
  oauthFrictionDetected: z.boolean().default(false),
  hostCandidateSlots: z.array(candidateSlotSchema).max(200).default([]),
  transientInviteeBusySlots: z.array(busyWindowSchema).max(200).default([]),
  icsFeedDigest: z.string().min(8).max(128).optional(),
  idempotencyKey: z.string().min(4).optional(),
  overlayNodes: z.array(z.string()).optional(),
  overlayEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const dynamicCalendarOverlayUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "PAUSED", "ANON_ICS_FALLBACK", "EXPIRED"]).optional(),
  overlayLoadLatencyMs: z.number().int().min(1).max(60_000).optional(),
  oauthFrictionDetected: z.boolean().optional(),
  hostCandidateSlots: z.never().optional(),
  transientInviteeBusySlots: z.never().optional(),
});

type CandidateSlot = z.infer<typeof candidateSlotSchema>;
type BusyWindow = z.infer<typeof busyWindowSchema>;
type DynamicCalendarOverlayCreateInput = z.infer<typeof dynamicCalendarOverlayCreateSchema>;
type DynamicCalendarOverlayUpdateInput = z.infer<typeof dynamicCalendarOverlayUpdateSchema>;

interface DynamicCalendarOverlayPrismaDeps {
  prisma: Pick<AlcalenBatch11PrismaClient, "alcalenDynamicCalendarOverlayF53" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface DynamicOverlaySlotResult {
  rankedCandidateSlots: Array<{ startIso: string; endIso: string; rank: number }>;
  conflictCount: number;
  slaWithin300msOverlay: boolean;
  anonIcsFallbackActive: boolean;
  effectiveProvider: "google" | "microsoft" | "anon_ics";
  recommendedState: "ACTIVE" | "ANON_ICS_FALLBACK";
  zeroStorageReadOnly: true;
}

function windowsOverlap(
  slotStartMs: number,
  slotEndMs: number,
  busyStartMs: number,
  busyEndMs: number
): boolean {
  return slotStartMs < busyEndMs && slotEndMs > busyStartMs;
}

function computeDynamicOverlaySlots(
  hostSlots: readonly CandidateSlot[],
  busySlots: readonly BusyWindow[],
  options: {
    provider: "google" | "microsoft" | "anon_ics";
    overlayLoadLatencyMs: number;
    oauthFrictionDetected: boolean;
  }
): DynamicOverlaySlotResult {
  const parsedBusy = busySlots
    .map((window) => ({
      startMs: Date.parse(window.startIso),
      endMs: Date.parse(window.endIso),
    }))
    .filter(
      (window) =>
        Number.isFinite(window.startMs) && Number.isFinite(window.endMs) && window.endMs > window.startMs
    );

  let conflictCount = 0;
  const available: Array<{ startIso: string; endIso: string; rank: number }> = [];

  for (let i = 0; i < hostSlots.length; i += 1) {
    const slot = hostSlots[i];
    const startMs = Date.parse(slot.startIso);
    const endMs = Date.parse(slot.endIso);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      continue;
    }

    const hasConflict = parsedBusy.some((busy) => windowsOverlap(startMs, endMs, busy.startMs, busy.endMs));
    if (hasConflict) {
      conflictCount += 1;
      continue;
    }

    available.push({
      startIso: slot.startIso,
      endIso: slot.endIso,
      rank: slot.rank ?? i + 1,
    });
  }

  available.sort((a, b) => {
    if (a.rank !== b.rank) {
      return a.rank - b.rank;
    }
    return a.startIso.localeCompare(b.startIso);
  });

  const anonIcsFallbackActive = options.oauthFrictionDetected || options.provider === "anon_ics";
  let effectiveProvider: "google" | "microsoft" | "anon_ics" = options.provider;
  if (options.oauthFrictionDetected) {
    effectiveProvider = "anon_ics";
  }

  let recommendedState: "ACTIVE" | "ANON_ICS_FALLBACK" = "ACTIVE";
  if (anonIcsFallbackActive) {
    recommendedState = "ANON_ICS_FALLBACK";
  }

  return {
    rankedCandidateSlots: available,
    conflictCount,
    slaWithin300msOverlay: options.overlayLoadLatencyMs < 300,
    anonIcsFallbackActive,
    effectiveProvider,
    recommendedState,
    zeroStorageReadOnly: true,
  };
}

class LifecycleRepository extends ErasingStateRepository {
  override async updateWithOptimisticLock(
    params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
  ) {
    const row = await this.findActiveById(params.tenantId, params.id);
    if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
    const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
    if (row.version !== params.expectedVersion) return conflict;
    if (row.status === "EXPIRED") return conflict;
    if (params.status === "EXPIRED")
      return super.updateWithOptimisticLock({
        ...params,
        payload: {
          rankedCandidateSlots: [],
          hostCalendarId: null,
          icsFeedDigest: null,
          overlaySessionDigest: null,
          transientBusyBlockCount: 0,
          conflictCount: 0,
          anonIcsFallbackActive: false,
          effectiveProvider: null,
          recommendedState: "EXPIRED",
        },
      });
    const prior = JSON.parse(row.payloadJson);
    const friction = params.payload.oauthFrictionDetected ?? prior.oauthFrictionDetected;
    const fallback = friction || prior.provider === "anon_ics";
    if (params.status === "ANON_ICS_FALLBACK" && !fallback) return conflict;
    const latency = params.payload.overlayLoadLatencyMs ?? prior.overlayLoadLatencyMs;
    const resolved = fallback ? "ANON_ICS_FALLBACK" : "ACTIVE";
    const changed = latency !== prior.overlayLoadLatencyMs || friction !== prior.oauthFrictionDetected;
    return super.updateWithOptimisticLock({
      ...params,
      status: (params.status ?? row.status) === "PAUSED" ? "PAUSED" : resolved,
      payload: {
        ...params.payload,
        effectiveProvider: fallback ? "anon_ics" : prior.provider,
        anonIcsFallbackActive: fallback,
        recommendedState: fallback ? "ANON_ICS_FALLBACK" : "ACTIVE",
        slaWithin300msOverlay: latency < 300,
        ...(changed ? { overlaySessionDigest: null } : {}),
      },
    });
  }
}
function createDynamicCalendarOverlayPrismaRouteHandlers(deps: DynamicCalendarOverlayPrismaDeps) {
  const repository = new LifecycleRepository(
    "R18-F53",
    deps.prisma.alcalenDynamicCalendarOverlayF53,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<
    DynamicCalendarOverlayCreateInput,
    DynamicCalendarOverlayUpdateInput
  >({
    featureId: "R18-F53",
    eventType: "com.meridian.r18.dynamic_calendar_overlay_savvycal_ux.v1",
    routePath: "/api/v2/alcalen/dynamic-calendar-overlay-savvycal-ux",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: dynamicCalendarOverlayCreateSchema,
    updateSchema: dynamicCalendarOverlayUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.overlayNodes && input.overlayEdges
        ? { nodes: input.overlayNodes, edges: input.overlayEdges }
        : null,
    computeDomainPayload: (input, actor) => {
      const overlayResult = computeDynamicOverlaySlots(
        input.hostCandidateSlots,
        input.transientInviteeBusySlots,
        {
          provider: input.provider,
          overlayLoadLatencyMs: input.overlayLoadLatencyMs,
          oauthFrictionDetected: input.oauthFrictionDetected,
        }
      );

      const sanitizedBusyWindows = input.transientInviteeBusySlots.map((window) => ({
        startIso: window.startIso,
        endIso: window.endIso,
      }));

      const digestInput = [
        input.provider,
        overlayResult.effectiveProvider,
        input.hostCalendarId,
        String(input.overlayLoadLatencyMs),
        String(input.oauthFrictionDetected),
        String(overlayResult.rankedCandidateSlots.length),
        JSON.stringify(sanitizedBusyWindows),
      ].join("|");

      const overlaySessionDigest = createHmac("sha256", deps.signingSecret)
        .update(JSON.stringify(["overlay-v2", actor.tenantId, digestInput]))
        .digest("hex");

      return {
        provider: input.provider,
        effectiveProvider: overlayResult.effectiveProvider,
        hostCalendarId: input.hostCalendarId,
        zeroStorageReadOnly: true,
        rawInviteeTitlesStored: 0,
        overlayLoadLatencyMs: input.overlayLoadLatencyMs,
        slaWithin300msOverlay: overlayResult.slaWithin300msOverlay,
        oauthFrictionDetected: input.oauthFrictionDetected,
        anonIcsFallbackActive: overlayResult.anonIcsFallbackActive,
        recommendedState: overlayResult.recommendedState,
        rankedCandidateSlots: overlayResult.rankedCandidateSlots,
        conflictCount: overlayResult.conflictCount,
        transientBusyBlockCount: sanitizedBusyWindows.length,
        icsFeedDigest: input.icsFeedDigest ?? null,
        overlaySessionDigest,
      };
    },
  });
}

export {
  computeDynamicOverlaySlots,
  createDynamicCalendarOverlayPrismaRouteHandlers,
  dynamicCalendarOverlayCreateSchema,
  dynamicCalendarOverlayUpdateSchema,
};
export type {
  BusyWindow,
  CandidateSlot,
  DynamicCalendarOverlayCreateInput,
  DynamicCalendarOverlayPrismaDeps,
  DynamicCalendarOverlayUpdateInput,
  DynamicOverlaySlotResult,
};
