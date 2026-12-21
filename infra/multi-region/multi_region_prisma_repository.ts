import { createHash } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch8PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const FEATURE_ID = "R18-F36";
const EVENT_TYPE = "com.meridian.r18.active_active_multi_region_geo_replication.v1";
const ROUTE_PATH = "/api/v2/alcalen/active-active-multi-region-geo-replication";
const CONTRACT_VERSION = "internal.core.v1";
const SLA_TARGET_TTFB_MS = 80;

const geoDnsPolicySchema = z.enum(["latency", "geoproximity", "failover"]);
const multiRegionStatusSchema = z.enum(["ACTIVE", "FAILOVER", "DRAINING", "DEGRADED_FALLBACK"]);

const multiRegionCreateSchema = z
  .object({
    homeRegion: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
    replicaRegions: z
      .array(
        z
          .string()
          .trim()
          .toLowerCase()
          .regex(/^[a-z0-9][a-z0-9-]{1,62}$/)
      )
      .min(1)
      .max(8),
    geoDnsPolicy: geoDnsPolicySchema,
    replicationLagMs: z.number().min(0).default(18),
    edgeToRegionTtfbMs: z.number().min(0).default(42),
    idempotencyKey: z.string().min(4).optional(),
    topologyNodes: z.array(z.string()).optional(),
    topologyEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  })
  .refine(
    (v) => new Set([v.homeRegion, ...v.replicaRegions]).size === v.replicaRegions.length + 1,
    "All replicas must be distinct from the primary"
  );
const multiRegionUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "DEGRADED_FALLBACK"]).optional(),
  edgeToRegionTtfbMs: z.number().min(0).optional(),
});

type GeoDnsPolicy = z.infer<typeof geoDnsPolicySchema>;
type MultiRegionStatus = z.infer<typeof multiRegionStatusSchema>;
type MultiRegionCreateInput = z.infer<typeof multiRegionCreateSchema>;
type MultiRegionUpdateInput = z.infer<typeof multiRegionUpdateSchema>;

interface ShardRoutingTableInput {
  tenantId: string;
  homeRegion: string;
  replicaRegions: readonly string[];
  geoDnsPolicy: GeoDnsPolicy;
}

interface ShardRouteEntry {
  region: string;
  role: "PRIMARY" | "REPLICA";
  priority: number;
  shardKeyHash: string;
}

interface ShardRoutingTable {
  shardTopologyDigest: string;
  homeRegion: string;
  replicaRegions: string[];
  geoDnsPolicy: GeoDnsPolicy;
  routes: ShardRouteEntry[];
}

interface MultiRegionPrismaDeps {
  prisma: Pick<AlcalenBatch8PrismaClient, "alcalenRegionalShardDirectoryF36" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function computeShardRoutingTable(params: ShardRoutingTableInput): ShardRoutingTable {
  const normalizedHome = params.homeRegion.trim().toLowerCase();
  const sortedReplicas = Array.from(new Set(params.replicaRegions.map((r) => r.trim().toLowerCase())))
    .filter((r) => r !== normalizedHome)
    .sort();
  const canonical = [
    `feature:${FEATURE_ID}`,
    `contract:${CONTRACT_VERSION}`,
    `tenant:${params.tenantId}`,
    `home:${normalizedHome}`,
    `replicas:${sortedReplicas.join(",")}`,
    `policy:${params.geoDnsPolicy}`,
  ].join("\n");
  const shardTopologyDigest = sha256Hex(canonical);

  const routes: ShardRouteEntry[] = [
    {
      region: normalizedHome,
      role: "PRIMARY",
      priority: 1,
      shardKeyHash: sha256Hex(`${shardTopologyDigest}:primary:${normalizedHome}`),
    },
    ...sortedReplicas.map((region, index) => ({
      region,
      role: "REPLICA" as const,
      priority: index + 2,
      shardKeyHash: sha256Hex(`${shardTopologyDigest}:replica:${region}`),
    })),
  ];

  return {
    shardTopologyDigest,
    homeRegion: normalizedHome,
    replicaRegions: sortedReplicas,
    geoDnsPolicy: params.geoDnsPolicy,
    routes,
  };
}

function buildMultiRegionPayload(
  input: MultiRegionCreateInput,
  tenantId: string,
  degraded: boolean
): Record<string, unknown> {
  const routingTable = computeShardRoutingTable({
    tenantId,
    homeRegion: input.homeRegion,
    replicaRegions: input.replicaRegions,
    geoDnsPolicy: input.geoDnsPolicy,
  });
  const slaCompliant = input.edgeToRegionTtfbMs < SLA_TARGET_TTFB_MS;

  return {
    featureId: FEATURE_ID,
    contractVersion: CONTRACT_VERSION,
    homeRegion: routingTable.homeRegion,
    replicaRegions: routingTable.replicaRegions,
    regionCount: routingTable.routes.length,
    geoDnsPolicy: routingTable.geoDnsPolicy,
    replicationLagMs: input.replicationLagMs,
    edgeToRegionTtfbMs: input.edgeToRegionTtfbMs,
    shardTopologyDigest: routingTable.shardTopologyDigest,
    routingTable: routingTable.routes,
    slaTargetTtfbMs: SLA_TARGET_TTFB_MS,
    slaCompliant,
    degradedFallback: degraded,
  };
}

function createMultiRegionPrismaRouteHandlers(deps: MultiRegionPrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      const measurement = params.payload.edgeToRegionTtfbMs;
      if (typeof measurement === "number")
        return super.updateWithOptimisticLock({
          ...params,
          payload: { ...params.payload, slaCompliant: measurement < 80 },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new LifecycleRepository(
    FEATURE_ID,
    deps.prisma.alcalenRegionalShardDirectoryF36,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<MultiRegionCreateInput, MultiRegionUpdateInput>({
    featureId: FEATURE_ID,
    eventType: EVENT_TYPE,
    routePath: ROUTE_PATH,
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: multiRegionCreateSchema,
    updateSchema: multiRegionUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.topologyNodes && input.topologyEdges
        ? { nodes: input.topologyNodes, edges: input.topologyEdges }
        : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildMultiRegionPayload(input, actor.tenantId, degraded),
  });
}

export {
  buildMultiRegionPayload,
  computeShardRoutingTable,
  CONTRACT_VERSION,
  createMultiRegionPrismaRouteHandlers,
  EVENT_TYPE,
  FEATURE_ID,
  geoDnsPolicySchema,
  multiRegionCreateSchema,
  multiRegionStatusSchema,
  multiRegionUpdateSchema,
  ROUTE_PATH,
  SLA_TARGET_TTFB_MS,
};
export type {
  GeoDnsPolicy,
  MultiRegionCreateInput,
  MultiRegionPrismaDeps,
  MultiRegionStatus,
  MultiRegionUpdateInput,
  ShardRouteEntry,
  ShardRoutingTable,
  ShardRoutingTableInput,
};
