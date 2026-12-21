import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch9PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const TERRITORY_ROUTER_FEATURE_ID = "R18-F42";
const TERRITORY_ROUTER_EVENT_TYPE = "com.meridian.r18.account_ownership_territory_router.v1";
const TERRITORY_ROUTER_ROUTE_PATH = "/api/v2/alcalen/account-ownership-territory-router";
const TERRITORY_ROUTER_CONTRACT_VERSION = "internal.core.v1";
const TERRITORY_ROUTER_SLA_TARGET_ACCURACY_PCT = 99.8;

const TERRITORY_TIER_PRIORITY: Readonly<Record<TerritoryFirmographicTier, number>> = {
  enterprise: 1,
  mid_market: 2,
  smb: 3,
};

const territoryRouterCreateSchema = z.object({
  accountDomain: z
    .string()
    .trim()
    .toLowerCase()
    .max(253)
    .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/),
  geoRegion: z.enum(["NA", "EMEA", "APAC", "LATAM"]),
  firmographicTier: z.enum(["enterprise", "mid_market", "smb"]),
  ownerAeId: z.string().trim().min(2).max(128),
  crmDeltaCursor: z.string().trim().min(1).max(2048).default("cursor-0"),
  routeAccuracyPct: z.number().min(0).max(100).default(99.9),
  idempotencyKey: z.string().min(4).optional(),
  territoryNodes: z.array(z.string()).optional(),
  territoryEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const territoryRouterUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "REBALANCING", "DEGRADED_FALLBACK"]).optional(),
  routeAccuracyPct: z.number().min(0).max(100).optional(),
});

type TerritoryGeoRegion = "NA" | "EMEA" | "APAC" | "LATAM";
type TerritoryFirmographicTier = "enterprise" | "mid_market" | "smb";
type TerritoryRuleStatus = "ACTIVE" | "SYNCED" | "REBALANCING" | "DEGRADED_FALLBACK";
type TerritoryRouterCreateInput = z.infer<typeof territoryRouterCreateSchema>;
type TerritoryRouterUpdateInput = z.infer<typeof territoryRouterUpdateSchema>;

interface TerritoryResolutionResult {
  accountDomain: string;
  geoRegion: TerritoryGeoRegion;
  firmographicTier: TerritoryFirmographicTier;
  ownerAeId: string;
  crmDeltaCursor: string;
  territoryKey: string;
  routingPriority: number;
  routeAccuracyPct: number;
  territoryRuleDigest: string;
  slaTargetAccuracyPct: number;
  slaCompliant: boolean;
}

interface TerritoryRouterPrismaDeps {
  prisma: Pick<AlcalenBatch9PrismaClient, "alcalenTerritoryRouteRuleF42" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function normalizeDomain(accountDomain: string): string {
  return accountDomain.trim().toLowerCase();
}

function resolveAccountTerritory(
  input: Pick<
    TerritoryRouterCreateInput,
    "accountDomain" | "geoRegion" | "firmographicTier" | "ownerAeId" | "crmDeltaCursor" | "routeAccuracyPct"
  >
): TerritoryResolutionResult {
  const accountDomain = normalizeDomain(input.accountDomain);
  const territoryKey = `${input.geoRegion.toLowerCase()}-${input.firmographicTier}`;
  const routingPriority = TERRITORY_TIER_PRIORITY[input.firmographicTier];
  const canonicalRule = JSON.stringify({
    accountDomain,
    geoRegion: input.geoRegion,
    firmographicTier: input.firmographicTier,
    ownerAeId: input.ownerAeId,
    crmDeltaCursor: input.crmDeltaCursor,
    routeAccuracyPct: input.routeAccuracyPct,
    territoryKey,
    routingPriority,
  });
  const territoryRuleDigest = createHash("sha256").update(canonicalRule).digest("hex");
  const slaCompliant = input.routeAccuracyPct >= TERRITORY_ROUTER_SLA_TARGET_ACCURACY_PCT;

  return {
    accountDomain,
    geoRegion: input.geoRegion,
    firmographicTier: input.firmographicTier,
    ownerAeId: input.ownerAeId,
    crmDeltaCursor: input.crmDeltaCursor,
    territoryKey,
    routingPriority,
    routeAccuracyPct: input.routeAccuracyPct,
    territoryRuleDigest,
    slaTargetAccuracyPct: TERRITORY_ROUTER_SLA_TARGET_ACCURACY_PCT,
    slaCompliant,
  };
}

function signTerritory(
  resolved: {
    accountDomain: string;
    geoRegion: string;
    firmographicTier: string;
    ownerAeId: string;
    routeAccuracyPct: number;
    territoryKey: string;
    routingPriority: number;
  },
  crmDeltaCursorDigest: string,
  tenantId: string,
  signingSecret: string
) {
  const canonicalEnvelope = JSON.stringify({
    tenantId,
    contractVersion: TERRITORY_ROUTER_CONTRACT_VERSION,
    accountDomain: resolved.accountDomain,
    geoRegion: resolved.geoRegion,
    firmographicTier: resolved.firmographicTier,
    ownerAeId: resolved.ownerAeId,
    crmDeltaCursorDigest,
    routeAccuracyPct: resolved.routeAccuracyPct,
    territoryKey: resolved.territoryKey,
    routingPriority: resolved.routingPriority,
  });
  const territoryRuleDigest = createHash("sha256").update(canonicalEnvelope).digest("hex");
  const routeSignature = createHmac("sha256", signingSecret).update(territoryRuleDigest).digest("hex");

  return { territoryRuleDigest, routeSignature };
}
function buildTerritoryRouterPayload(
  input: TerritoryRouterCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const resolved = resolveAccountTerritory(input);
  const crmDeltaCursorDigest = createHmac("sha256", signingSecret)
    .update(JSON.stringify([tenantId, resolved.crmDeltaCursor]))
    .digest("hex");
  const { territoryRuleDigest, routeSignature } = signTerritory(
    resolved,
    crmDeltaCursorDigest,
    tenantId,
    signingSecret
  );
  return {
    contractVersion: TERRITORY_ROUTER_CONTRACT_VERSION,
    accountDomain: resolved.accountDomain,
    geoRegion: resolved.geoRegion,
    firmographicTier: resolved.firmographicTier,
    ownerAeId: resolved.ownerAeId,
    crmDeltaCursorDigest,
    territoryKey: resolved.territoryKey,
    routingPriority: resolved.routingPriority,
    routeAccuracyPct: resolved.routeAccuracyPct,
    territoryRuleDigest,
    routeSignature,
    slaTargetAccuracyPct: TERRITORY_ROUTER_SLA_TARGET_ACCURACY_PCT,
    slaCompliant: resolved.slaCompliant,
    degradedFallback: degraded,
  };
}

function createTerritoryRouterPrismaRouteHandlers(deps: TerritoryRouterPrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      if (typeof params.payload.routeAccuracyPct === "number") {
        const prior = JSON.parse(row.payloadJson);
        if (!prior.crmDeltaCursorDigest) return conflict;
        const proof = signTerritory(
          { ...prior, ...params.payload },
          prior.crmDeltaCursorDigest,
          params.tenantId,
          deps.signingSecret
        );
        return super.updateWithOptimisticLock({
          ...params,
          payload: {
            ...params.payload,
            ...proof,
            slaCompliant: params.payload.routeAccuracyPct >= TERRITORY_ROUTER_SLA_TARGET_ACCURACY_PCT,
          },
        });
      }
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new LifecycleRepository(
    TERRITORY_ROUTER_FEATURE_ID,
    deps.prisma.alcalenTerritoryRouteRuleF42,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<TerritoryRouterCreateInput, TerritoryRouterUpdateInput>({
    featureId: TERRITORY_ROUTER_FEATURE_ID,
    eventType: TERRITORY_ROUTER_EVENT_TYPE,
    routePath: TERRITORY_ROUTER_ROUTE_PATH,
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: territoryRouterCreateSchema,
    updateSchema: territoryRouterUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.territoryNodes && input.territoryEdges
        ? { nodes: input.territoryNodes, edges: input.territoryEdges }
        : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildTerritoryRouterPayload(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  buildTerritoryRouterPayload,
  createTerritoryRouterPrismaRouteHandlers,
  resolveAccountTerritory,
  TERRITORY_ROUTER_CONTRACT_VERSION,
  TERRITORY_ROUTER_EVENT_TYPE,
  TERRITORY_ROUTER_FEATURE_ID,
  TERRITORY_ROUTER_ROUTE_PATH,
  TERRITORY_ROUTER_SLA_TARGET_ACCURACY_PCT,
  territoryRouterCreateSchema,
  territoryRouterUpdateSchema,
};
export type {
  TerritoryFirmographicTier,
  TerritoryGeoRegion,
  TerritoryResolutionResult,
  TerritoryRouterCreateInput,
  TerritoryRouterPrismaDeps,
  TerritoryRouterUpdateInput,
  TerritoryRuleStatus,
};
