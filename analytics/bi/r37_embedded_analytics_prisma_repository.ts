import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch5PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const r37EmbeddedAnalyticsCreateSchema = z.object({
  dashboardId: z.string().min(2).max(128),
  embedTtlSeconds: z.number().int().min(60).max(900).default(300),
  rlsFilters: z.record(z.enum(["region", "team"]), z.string().trim().min(1).max(128)).default({}),
  renderLatencyMs: z.number().min(0).max(10000).default(120),
  idempotencyKey: z.string().min(4).optional(),
  queryNodes: z.array(z.string()).optional(),
  queryEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const r37EmbeddedAnalyticsUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "PAUSED", "REVOKED", "DEGRADED_FALLBACK"]).optional(),
  embedTtlSeconds: z.never().optional(),
});

type R37EmbeddedAnalyticsCreateInput = z.infer<typeof r37EmbeddedAnalyticsCreateSchema>;
type R37EmbeddedAnalyticsUpdateInput = z.infer<typeof r37EmbeddedAnalyticsUpdateSchema>;

interface R37EmbeddedAnalyticsPrismaDeps {
  prisma: Pick<AlcalenBatch5PrismaClient, "alcalenReportScheduleF23" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function mintShortLivedEmbedJwt(
  claims: {
    iss: string;
    sub: string;
    tenantId: string;
    dashboardId: string;
    rlsPredicateDigest: string;
    aud: "r37";
    iat: number;
    exp: number;
  },
  signingSecret: string
): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const sig = createHmac("sha256", signingSecret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${sig}`;
}

function createR37EmbeddedAnalyticsPrismaRouteHandlers(deps: R37EmbeddedAnalyticsPrismaDeps) {
  class DecisionRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      if (row.version !== params.expectedVersion || row.status === "REVOKED")
        return { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (params.status === "REVOKED")
        return super.updateWithOptimisticLock({
          ...params,
          payload: {
            embedTokenIssued: false,
            embedTokenFingerprint: null,
            rlsPredicateDigest: null,
            embedTtlSeconds: 0,
          },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new DecisionRepository(
    "R18-F23",
    deps.prisma.alcalenReportScheduleF23,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<R37EmbeddedAnalyticsCreateInput, R37EmbeddedAnalyticsUpdateInput>({
    featureId: "R18-F23",
    eventType: "com.meridian.r18.r37_embedded_analytics_executive_dashboards.v1",
    routePath: "/api/v2/alcalen/r37-embedded-analytics-executive-dashboards",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: r37EmbeddedAnalyticsCreateSchema,
    updateSchema: r37EmbeddedAnalyticsUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.queryNodes && input.queryEdges ? { nodes: input.queryNodes, edges: input.queryEdges } : null,
    computeDomainPayload: (input, actor, degraded) => {
      const iat = Math.floor(Date.now() / 1000);
      const exp = iat + input.embedTtlSeconds;
      const rlsPredicateDigest = createHmac("sha256", deps.signingSecret)
        .update(
          JSON.stringify([
            actor.tenantId,
            actor.actorId,
            input.dashboardId,
            Object.entries(input.rlsFilters).sort(([a], [b]) => a.localeCompare(b)),
          ])
        )
        .digest("hex");
      const embedJwt = mintShortLivedEmbedJwt(
        {
          iss: "alcalen-bi-r37",
          aud: "r37",
          rlsPredicateDigest,
          sub: actor.actorId,
          tenantId: actor.tenantId,
          dashboardId: input.dashboardId,
          iat,
          exp,
        },
        deps.signingSecret
      );
      return {
        contractVersion: "contracts.bi.embed.jwt.v1",
        dashboardId: input.dashboardId,
        embedTtlSeconds: input.embedTtlSeconds,
        embedTokenIssued: true,
        embedTokenFingerprint: createHash("sha256").update(embedJwt).digest("hex"),
        rlsPredicateDigest,
        renderLatencyMs: input.renderLatencyMs,
        slaTargetP95Ms: 250,
        slaCompliant: input.renderLatencyMs <= 250,
        degradedFallback: degraded,
      };
    },
  });
}

export {
  createR37EmbeddedAnalyticsPrismaRouteHandlers,
  mintShortLivedEmbedJwt,
  r37EmbeddedAnalyticsCreateSchema,
  r37EmbeddedAnalyticsUpdateSchema,
};
export type {
  R37EmbeddedAnalyticsCreateInput,
  R37EmbeddedAnalyticsPrismaDeps,
  R37EmbeddedAnalyticsUpdateInput,
};
