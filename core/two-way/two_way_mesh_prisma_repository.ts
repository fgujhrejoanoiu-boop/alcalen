import { createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch2PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  type PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";
import { ErasingStateRepository } from "../booking-holds/erase";

const twoWayMeshCreateSchema = z.object({
  calendarProvider: z.enum(["GOOGLE", "OUTLOOK", "CALDAV"]),
  externalCalendarId: z.string().min(2),
  syncCursor: z.string().trim().min(1).max(4096),
  conflictStrategy: z.enum(["SERVER_WINS", "LATEST_ETAG", "MANUAL_REVIEW"]).default("LATEST_ETAG"),
  idempotencyKey: z.string().min(4).optional(),
  syncNodes: z.array(z.string()).optional(),
  syncEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const twoWayMeshUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "CONFLICT", "PAUSED", "DEGRADED_FALLBACK"]).optional(),
  syncCursor: z.string().trim().min(1).max(4096).optional(),
});

type TwoWayMeshCreateInput = z.infer<typeof twoWayMeshCreateSchema>;
type TwoWayMeshUpdateInput = z.infer<typeof twoWayMeshUpdateSchema>;
type SyncConflictStrategy = TwoWayMeshCreateInput["conflictStrategy"];
type SyncConflictOutcome = "KEEP_LOCAL" | "ACCEPT_REMOTE" | "ESCALATE_MANUAL_REVIEW" | "NO_CONFLICT";

interface TwoWayMeshPrismaDeps {
  prisma: Pick<AlcalenBatch2PrismaClient, "alcalenCoreF08State" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

/**
 * Deterministically resolves a two-way calendar sync conflict given strategy and ETags.
 */
function resolveSyncConflict(
  strategy: SyncConflictStrategy,
  localEtag: string,
  remoteEtag: string
): { outcome: SyncConflictOutcome; winningEtag: string | null } {
  if (localEtag === remoteEtag) {
    return { outcome: "NO_CONFLICT", winningEtag: localEtag };
  }
  if (strategy === "SERVER_WINS") {
    return { outcome: "KEEP_LOCAL", winningEtag: localEtag };
  }
  if (strategy === "MANUAL_REVIEW") {
    return { outcome: "ESCALATE_MANUAL_REVIEW", winningEtag: null };
  }
  return { outcome: "ESCALATE_MANUAL_REVIEW", winningEtag: null };
}

function createTwoWayMeshPrismaRouteHandlers(deps: TwoWayMeshPrismaDeps) {
  class CursorRepository extends ErasingStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      if (params.payload.syncCursor === undefined) return super.updateWithOptimisticLock(params);
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      if (
        row.version !== params.expectedVersion ||
        row.status !== "ACTIVE" ||
        (params.status !== undefined && params.status !== "ACTIVE")
      )
        return { updated: false, reason: "VERSION_CONFLICT" } as const;
      const prior = JSON.parse(row.payloadJson);
      const etagDigest = createHmac("sha256", deps.signingSecret)
        .update(
          JSON.stringify([
            params.tenantId,
            prior.calendarProvider,
            prior.externalCalendarId,
            params.payload.syncCursor,
            prior.conflictStrategy,
          ])
        )
        .digest("hex");
      return super.updateWithOptimisticLock({
        ...params,
        payload: { syncCursor: null, etagDigest, conflictResolutionOutcome: "AWAITING_PROVIDER" },
      });
    }
  }
  const repository = new CursorRepository(
    "R18-F08",
    deps.prisma.alcalenCoreF08State,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<TwoWayMeshCreateInput, TwoWayMeshUpdateInput>({
    featureId: "R18-F08",
    eventType: "com.meridian.r18.two_way_google_outlook_caldav_mesh.v1",
    routePath: "/api/v2/alcalen/two-way-google-outlook-caldav-mesh",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: twoWayMeshCreateSchema,
    updateSchema: twoWayMeshUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.syncNodes && input.syncEdges ? { nodes: input.syncNodes, edges: input.syncEdges } : null,
    computeDomainPayload: (input, actor, degraded) => {
      const etagDigest = createHmac("sha256", deps.signingSecret)
        .update(
          JSON.stringify([
            actor.tenantId,
            input.calendarProvider,
            input.externalCalendarId,
            input.syncCursor,
            input.conflictStrategy,
          ])
        )
        .digest("hex");
      const conflictResolutionOutcome = "AWAITING_PROVIDER";
      return {
        calendarProvider: input.calendarProvider,
        externalCalendarId: input.externalCalendarId,

        conflictStrategy: input.conflictStrategy,
        conflictResolutionOutcome,
        etagDigest,
        isolateQuotaMs: 20,
        degradedFallback: degraded,
      };
    },
  });
}

export {
  createTwoWayMeshPrismaRouteHandlers,
  resolveSyncConflict,
  twoWayMeshCreateSchema,
  twoWayMeshUpdateSchema,
};
export type {
  SyncConflictOutcome,
  SyncConflictStrategy,
  TwoWayMeshCreateInput,
  TwoWayMeshPrismaDeps,
  TwoWayMeshUpdateInput,
};
