import { createHash } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch3PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const searchCandidateSchema = z.object({
  docId: z.string().min(1),
  bm25Score: z.number().min(0),
  vectorScore: z.number().min(0).max(1),
  tenantTag: z.string().min(1).optional(),
});

const r24HybridSearchCreateSchema = z.object({
  indexName: z.string().min(2).max(128),
  queryText: z.string().min(1).max(1024),
  rrfK: z.number().int().min(1).max(200).default(60),
  candidates: z.array(searchCandidateSchema).min(1).max(50),
  checkpointCursor: z.string().min(1).optional(),
  idempotencyKey: z.string().min(4).optional(),
  pipelineNodes: z.array(z.string()).optional(),
  pipelineEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const r24HybridSearchUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "REINDEXING", "DEGRADED_FALLBACK", "ARCHIVED"]).optional(),
  checkpointCursor: z.string().min(1).optional(),
});

type R24HybridSearchCreateInput = z.infer<typeof r24HybridSearchCreateSchema>;
type R24HybridSearchUpdateInput = z.infer<typeof r24HybridSearchUpdateSchema>;

interface R24HybridSearchPrismaDeps {
  prisma: Pick<AlcalenBatch3PrismaClient, "alcalenSearchSyncCheckpointF14" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface FusedSearchHit {
  docId: string;
  rrfScore: number;
  bm25Rank: number;
  vectorRank: number;
}

function fuseBm25AndVectorRrf(
  candidates: R24HybridSearchCreateInput["candidates"],
  rrfK: number,
  degraded: boolean
): FusedSearchHit[] {
  const byBm25 = [...candidates].sort((a, b) => b.bm25Score - a.bm25Score);
  const byVector = [...candidates].sort((a, b) => b.vectorScore - a.vectorScore);
  const bm25RankMap = new Map<string, number>();
  const vectorRankMap = new Map<string, number>();
  byBm25.forEach((c, idx) => {
    bm25RankMap.set(c.docId, idx + 1);
  });
  byVector.forEach((c, idx) => {
    vectorRankMap.set(c.docId, idx + 1);
  });

  return candidates
    .map((c) => {
      const bm25Rank = bm25RankMap.get(c.docId) ?? candidates.length;
      const vectorRank = vectorRankMap.get(c.docId) ?? candidates.length;
      const lexicalTerm = 1 / (rrfK + bm25Rank);
      const vectorTerm = degraded ? 0 : 1 / (rrfK + vectorRank);
      return {
        docId: c.docId,
        rrfScore: Number((lexicalTerm + vectorTerm).toFixed(6)),
        bm25Rank,
        vectorRank,
      };
    })
    .sort((a, b) => b.rrfScore - a.rrfScore);
}

function createR24HybridSearchPrismaRouteHandlers(deps: R24HybridSearchPrismaDeps) {
  const repository = new PrismaAlcalenStateRepository(
    "R18-F14",
    deps.prisma.alcalenSearchSyncCheckpointF14,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<R24HybridSearchCreateInput, R24HybridSearchUpdateInput>({
    featureId: "R18-F14",
    eventType: "com.meridian.r18.r24_hybrid_lexical_vector_search_adapter.v1",
    routePath: "/api/v2/alcalen/r24-hybrid-lexical-vector-search-adapter",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: r24HybridSearchCreateSchema,
    updateSchema: r24HybridSearchUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.pipelineNodes && input.pipelineEdges
        ? { nodes: input.pipelineNodes, edges: input.pipelineEdges }
        : null,
    computeDomainPayload: (input, actor, degraded) => {
      const scopedCandidates = input.candidates.filter((c) => !c.tenantTag || c.tenantTag === actor.tenantId);
      const rankedHits = fuseBm25AndVectorRrf(scopedCandidates, input.rrfK, degraded);
      const checkpointHash = createHash("sha256")
        .update(`${actor.tenantId}:${input.indexName}:${input.queryText}`)
        .digest("hex");
      return {
        contractVersion: "contracts.search.hybrid.http.v1",
        indexName: input.indexName,
        fusionMode: degraded ? "BM25_LEXICAL_FALLBACK" : "BM25_ANN_RRF",
        rrfK: input.rrfK,
        rankedHits,
        filteredOutCrossTenantCount: input.candidates.length - scopedCandidates.length,
        checkpointCursor: input.checkpointCursor ?? checkpointHash.slice(0, 16),
        slaTargetP95Ms: 45,
        degradedFallback: degraded,
      };
    },
  });
}

export {
  createR24HybridSearchPrismaRouteHandlers,
  fuseBm25AndVectorRrf,
  r24HybridSearchCreateSchema,
  r24HybridSearchUpdateSchema,
};
export type {
  FusedSearchHit,
  R24HybridSearchCreateInput,
  R24HybridSearchPrismaDeps,
  R24HybridSearchUpdateInput,
};
