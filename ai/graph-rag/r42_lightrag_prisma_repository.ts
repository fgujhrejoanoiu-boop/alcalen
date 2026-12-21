import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch6PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const graphEdgeSchema = z.object({
  source: z.string().min(1).max(128),
  target: z.string().min(1).max(128),
  relation: z.string().min(1).max(64),
  weight: z.number().min(0).max(1).default(0.8),
});

const r42LightragCreateSchema = z
  .object({
    queryText: z.string().min(2).max(512),
    seedEntityId: z.string().min(1).max(128),
    entities: z.array(z.string().min(1).max(128)).min(1).max(100),
    edges: z.array(graphEdgeSchema).min(1).max(250),
    maxHops: z.number().int().min(1).max(3).default(2),
    queryLatencyMs: z.number().min(0).max(5000).default(84),
    idempotencyKey: z.string().min(4).optional(),
    dagNodes: z.array(z.string()).optional(),
    dagEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  })
  .refine((v) => {
    const nodes = new Set(v.entities);
    return (
      nodes.size === v.entities.length &&
      nodes.has(v.seedEntityId) &&
      v.edges.every((e) => nodes.has(e.source) && nodes.has(e.target))
    );
  }, "Graph references an unknown entity");
const r42LightragUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "STALE", "DEGRADED_FALLBACK"]).optional(),
  queryLatencyMs: z.number().min(0).max(5000).optional(),
});

type R42LightragCreateInput = z.infer<typeof r42LightragCreateSchema>;
type R42LightragUpdateInput = z.infer<typeof r42LightragUpdateSchema>;

interface R42LightragPrismaDeps {
  prisma: Pick<AlcalenBatch6PrismaClient, "alcalenGraphSyncEntityF28" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function traverseBoundedHops(
  seedEntityId: string,
  edges: readonly z.infer<typeof graphEdgeSchema>[],
  maxHops: number
): { reachedEntities: string[]; aggregateWeight: number } {
  const visited = new Set<string>([seedEntityId]);
  let frontier = new Set<string>([seedEntityId]);
  let aggregateWeight = 0;

  for (let hop = 0; hop < maxHops; hop += 1) {
    const nextFrontier = new Set<string>();
    for (const edge of edges) {
      if (frontier.has(edge.source) && !visited.has(edge.target)) {
        visited.add(edge.target);
        nextFrontier.add(edge.target);
        aggregateWeight += edge.weight;
      }
    }
    frontier = nextFrontier;
    if (frontier.size === 0) {
      break;
    }
  }

  return {
    reachedEntities: Array.from(visited).sort(),
    aggregateWeight: Math.round(aggregateWeight * 1000) / 1000,
  };
}

function createR42LightragPrismaRouteHandlers(deps: R42LightragPrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      if (row.status === "STALE") return conflict;
      const measurement = params.payload.queryLatencyMs;
      if (params.status === "STALE")
        return super.updateWithOptimisticLock({
          ...params,
          payload: {
            reachedEntities: [],
            reachedEntityCount: 0,
            aggregateWeight: 0,
            subgraphSignature: null,
            subgraphDigest: null,
          },
        });
      if (typeof measurement === "number")
        return super.updateWithOptimisticLock({
          ...params,
          payload: { ...params.payload, slaCompliant: measurement < 200 },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new LifecycleRepository(
    "R18-F28",
    deps.prisma.alcalenGraphSyncEntityF28,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<R42LightragCreateInput, R42LightragUpdateInput>({
    featureId: "R18-F28",
    eventType: "com.meridian.r18.r42_lightrag_multi_hop_context_enrichment.v1",
    routePath: "/api/v2/alcalen/r42-lightrag-multi-hop-context-enrichment",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: r42LightragCreateSchema,
    updateSchema: r42LightragUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.dagNodes && input.dagEdges ? { nodes: input.dagNodes, edges: input.dagEdges } : null,
    computeDomainPayload: (input, actor, degraded) => {
      const { reachedEntities, aggregateWeight } = traverseBoundedHops(
        input.seedEntityId,
        input.edges,
        input.maxHops
      );
      const canonicalEdges = [...input.edges]
        .map((edge) => JSON.stringify([edge.source, edge.target, edge.relation, edge.weight]))
        .sort();
      const canonicalSubgraph = JSON.stringify({
        tenantId: actor.tenantId,
        queryText: input.queryText,
        seedEntityId: input.seedEntityId,
        maxHops: input.maxHops,
        reachedEntities,
        edges: canonicalEdges,
        aggregateWeight,
      });
      const subgraphDigest = createHash("sha256").update(canonicalSubgraph).digest("hex");
      const subgraphSignature = createHmac("sha256", deps.signingSecret)
        .update(canonicalSubgraph)
        .digest("hex");
      return {
        contractVersion: "contracts.rag.graph.http.v1",
        seedEntityId: input.seedEntityId,
        maxHops: input.maxHops,
        indexedEntityCount: input.entities.length,
        reachedEntityCount: reachedEntities.length,
        reachedEntities,
        aggregateWeight,
        subgraphDigest,
        subgraphSignature,
        queryLatencyMs: input.queryLatencyMs,
        slaTargetP95Ms: 200,
        slaCompliant: input.queryLatencyMs < 200,
        degradedFallback: degraded,
      };
    },
  });
}

export {
  createR42LightragPrismaRouteHandlers,
  r42LightragCreateSchema,
  r42LightragUpdateSchema,
  traverseBoundedHops,
};
export type { R42LightragCreateInput, R42LightragPrismaDeps, R42LightragUpdateInput };
