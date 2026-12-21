import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch8PrismaClient } from "../../../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const P1_PARTICIPATING_REPOS = ["R12", "R18", "R20", "R21", "R22", "R26", "R29"] as const;

const platformIntegrationCreateSchema = z.object({
  platformId: z.enum(["P1_MERIDIAN_REVENUE_OS", "P7_VITATALENT_HEALTH_CLOUD"]),
  participatingRepos: z
    .array(z.enum(P1_PARTICIPATING_REPOS))
    .min(1)
    .max(7)
    .refine((v) => new Set(v).size === v.length, "Duplicate repository"),
  zedToken: z.string().trim().min(6).max(256),
  standaloneFallbackReady: z.boolean().default(false),
  sdkHopOverheadMs: z.number().min(0).max(500).default(12),
  fallbackSwitchoverMs: z.number().min(0).max(2000).default(185),
  idempotencyKey: z.string().min(4).optional(),
  workflowNodes: z.array(z.string()).optional(),
  workflowEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const platformIntegrationUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "STANDALONE_FALLBACK", "DEGRADED_FALLBACK"]).optional(),
  sdkHopOverheadMs: z.number().min(0).max(500).optional(),
});

type PlatformIntegrationCreateInput = z.infer<typeof platformIntegrationCreateSchema>;
type PlatformIntegrationUpdateInput = z.infer<typeof platformIntegrationUpdateSchema>;

interface PlatformIntegrationPrismaDeps {
  prisma: Pick<AlcalenBatch8PrismaClient, "alcalenPlatformIntegrationBindingF40" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function evaluatePlatformIntegrationSla(
  sdkHopOverheadMs: number,
  fallbackSwitchoverMs: number,
  standaloneFallbackReady: boolean
): { hopSlaCompliant: boolean; fallbackSlaCompliant: boolean; slaCompliant: boolean } {
  const hopSlaCompliant = sdkHopOverheadMs < 25;
  const fallbackSlaCompliant = standaloneFallbackReady && fallbackSwitchoverMs < 500;
  return {
    hopSlaCompliant,
    fallbackSlaCompliant,
    slaCompliant: hopSlaCompliant && fallbackSlaCompliant,
  };
}

function createPlatformIntegrationPrismaRouteHandlers(deps: PlatformIntegrationPrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      const prior = JSON.parse(row.payloadJson);
      const sla = evaluatePlatformIntegrationSla(
        params.payload.sdkHopOverheadMs ?? prior.sdkHopOverheadMs,
        prior.fallbackSwitchoverMs,
        prior.standaloneFallbackReady
      );
      const fallback = params.status === "STANDALONE_FALLBACK" || params.status === "DEGRADED_FALLBACK";
      return super.updateWithOptimisticLock({
        ...params,
        payload: {
          ...params.payload,
          ...sla,
          ...(fallback ? { bindingDigest: null, zedTokenAttestation: null } : {}),
        },
      });
    }
  }
  const repository = new LifecycleRepository(
    "R18-F40",
    deps.prisma.alcalenPlatformIntegrationBindingF40,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<PlatformIntegrationCreateInput, PlatformIntegrationUpdateInput>({
    featureId: "R18-F40",
    eventType: "com.meridian.r18.final_platform_integration_p1_meridian_revenue_o.v1",
    routePath: "/api/v2/alcalen/final-platform-integration",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: platformIntegrationCreateSchema,
    updateSchema: platformIntegrationUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.workflowNodes && input.workflowEdges
        ? { nodes: input.workflowNodes, edges: input.workflowEdges }
        : null,
    computeDomainPayload: (input, actor, degraded) => {
      const sortedRepos = Array.from(new Set(input.participatingRepos)).sort();
      const sla = evaluatePlatformIntegrationSla(
        input.sdkHopOverheadMs,
        input.fallbackSwitchoverMs,
        input.standaloneFallbackReady
      );
      const bindingDigest = createHash("sha256")
        .update(`${actor.tenantId}:${input.platformId}:${sortedRepos.join(",")}:${input.zedToken}`)
        .digest("hex");
      const zedTokenAttestation = createHmac("sha256", deps.signingSecret)
        .update(
          JSON.stringify([actor.tenantId, actor.actorId, input.platformId, sortedRepos, input.zedToken])
        )
        .digest("hex");
      return {
        contractVersion: "contracts.platform.sdk.p1_p8.v1",
        sdkPackage: "@meridian/r18-scheduling-sdk",
        platformId: input.platformId,
        participatingRepos: sortedRepos,
        standaloneFallbackReady: input.standaloneFallbackReady,
        sdkHopOverheadMs: input.sdkHopOverheadMs,
        fallbackSwitchoverMs: input.fallbackSwitchoverMs,
        slaTargetHopMs: 25,
        slaTargetFallbackMs: 500,
        hopSlaCompliant: sla.hopSlaCompliant,
        fallbackSlaCompliant: sla.fallbackSlaCompliant,
        slaCompliant: sla.slaCompliant,
        bindingDigest,
        zedTokenAttestation,
        degradedFallback: degraded,
      };
    },
  });
}

export {
  createPlatformIntegrationPrismaRouteHandlers,
  evaluatePlatformIntegrationSla,
  P1_PARTICIPATING_REPOS,
  platformIntegrationCreateSchema,
  platformIntegrationUpdateSchema,
};
export type { PlatformIntegrationCreateInput, PlatformIntegrationPrismaDeps, PlatformIntegrationUpdateInput };
