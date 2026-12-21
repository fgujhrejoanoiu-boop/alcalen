import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch14PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const conversionNoShowBiCreateSchema = z
  .object({
    funnelId: z.string().min(2).max(128),
    windowPeriod: z.enum(["7d", "30d", "90d", "quarter"]),
    pageViews: z.number().int().min(0),
    slotSelections: z.number().int().min(0),
    confirmedBookings: z.number().int().min(0),
    completedMeetings: z.number().int().min(0),
    noShowCount: z.number().int().min(0),
    r07DatasetRef: z.string().min(2).max(128).default("r07_booking_funnel_v1"),
    queryLatencyMs: z.number().min(0).default(110),
    idempotencyKey: z.string().min(4).optional(),
    biNodes: z.array(z.string()).optional(),
    biEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  })
  .refine(
    (v) =>
      v.pageViews <= Number.MAX_SAFE_INTEGER &&
      v.slotSelections <= v.pageViews &&
      v.confirmedBookings <= v.slotSelections &&
      v.completedMeetings + v.noShowCount <= v.confirmedBookings,
    "Inconsistent funnel totals"
  );

const conversionNoShowBiUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "PUBLISHED", "ARCHIVED", "DEGRADED_FALLBACK"]).optional(),
  queryLatencyMs: z.number().min(0).optional(),
});

type ConversionNoShowBiCreateInput = z.infer<typeof conversionNoShowBiCreateSchema>;
type ConversionNoShowBiUpdateInput = z.infer<typeof conversionNoShowBiUpdateSchema>;

interface ConversionNoShowBiPrismaDeps {
  prisma: Pick<AlcalenBatch14PrismaClient, "alcalenConversionNoShowBiF68" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface FunnelBiMetrics {
  conversionRatePct: number;
  noShowRatePct: number;
  completionRatePct: number;
  slaCompliant: boolean;
  snapshotDigest: string;
  r07AttestationSignature: string;
}

function computeFunnelBiMetrics(
  tenantId: string,
  input: ConversionNoShowBiCreateInput,
  signingSecret: string
): FunnelBiMetrics {
  const conversionRatePct = input.pageViews
    ? Number(((input.confirmedBookings / input.pageViews) * 100).toFixed(2))
    : 0;
  const noShowRatePct =
    input.confirmedBookings > 0
      ? Number(((input.noShowCount / input.confirmedBookings) * 100).toFixed(2))
      : 0;
  const completionRatePct =
    input.confirmedBookings > 0
      ? Number(((input.completedMeetings / input.confirmedBookings) * 100).toFixed(2))
      : 0;
  const slaCompliant = input.queryLatencyMs <= 500;

  const canonical = `${tenantId}|${input.funnelId}|${input.windowPeriod}|${input.pageViews}|${input.slotSelections}|${input.confirmedBookings}|${input.completedMeetings}|${input.noShowCount}|${input.r07DatasetRef}|${input.queryLatencyMs}`;
  const snapshotDigest = createHash("sha256").update(canonical).digest("hex");
  const r07AttestationSignature = createHmac("sha256", signingSecret).update(snapshotDigest).digest("hex");

  return {
    conversionRatePct,
    noShowRatePct,
    completionRatePct,
    slaCompliant,
    snapshotDigest,
    r07AttestationSignature,
  };
}

function buildConversionNoShowBiPayload(
  input: ConversionNoShowBiCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const metrics = computeFunnelBiMetrics(tenantId, input, signingSecret);
  return {
    contractVersion: "internal.core.v1",
    featureId: "R18-F68",
    funnelId: input.funnelId,
    windowPeriod: input.windowPeriod,
    pageViews: input.pageViews,
    slotSelections: input.slotSelections,
    confirmedBookings: input.confirmedBookings,
    completedMeetings: input.completedMeetings,
    noShowCount: input.noShowCount,
    r07DatasetRef: input.r07DatasetRef,
    queryLatencyMs: input.queryLatencyMs,
    conversionRatePct: metrics.conversionRatePct,
    noShowRatePct: metrics.noShowRatePct,
    completionRatePct: metrics.completionRatePct,
    slaCompliant: metrics.slaCompliant,
    snapshotDigest: metrics.snapshotDigest,
    r07AttestationSignature: metrics.r07AttestationSignature,
    degradedFallback: degraded,
  };
}

function createConversionNoShowBiPrismaRouteHandlers(deps: ConversionNoShowBiPrismaDeps) {
  class SnapshotRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const current = await this.findActiveById(params.tenantId, params.id);
      if (!current) return { updated: false, reason: "NOT_FOUND" } as const;
      if (current.version !== params.expectedVersion || current.status === "ARCHIVED")
        return { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (params.payload.queryLatencyMs === undefined) return super.updateWithOptimisticLock(params);
      const prior = JSON.parse(current.payloadJson);
      const parsed = conversionNoShowBiCreateSchema.parse({ ...prior, ...params.payload });
      const payload = buildConversionNoShowBiPayload(
        parsed,
        params.tenantId,
        deps.signingSecret,
        prior.degradedFallback === true
      );
      return super.updateWithOptimisticLock({ ...params, payload });
    }
  }
  const repository = new SnapshotRepository(
    "R18-F68",
    deps.prisma.alcalenConversionNoShowBiF68,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers({
    featureId: "R18-F68",
    eventType: "com.meridian.r18.booking_conversion_no_show_bi_r07.v1",
    routePath: "/api/v2/alcalen/booking-conversion-no-show-bi-r07",
    repository,
    resolveAuth: (request) =>
      deps.resolveAuth({
        ...request,
        requiredRoles: request.requiredRoles?.includes("auditor")
          ? ["admin", "auditor", "service"]
          : ["admin", "service"],
      }),
    signingSecret: deps.signingSecret,
    createSchema: conversionNoShowBiCreateSchema,
    updateSchema: conversionNoShowBiUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.biNodes && input.biEdges ? { nodes: input.biNodes, edges: input.biEdges } : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildConversionNoShowBiPayload(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  computeFunnelBiMetrics,
  conversionNoShowBiCreateSchema,
  conversionNoShowBiUpdateSchema,
  createConversionNoShowBiPrismaRouteHandlers,
};
export type {
  ConversionNoShowBiCreateInput,
  ConversionNoShowBiPrismaDeps,
  ConversionNoShowBiUpdateInput,
  FunnelBiMetrics,
};
