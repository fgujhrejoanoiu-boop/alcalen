import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch15PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const dynamicSeatingClassCreateSchema = z
  .object({
    classTitle: z.string().min(2).max(160),
    instructorUserId: z.string().min(2).max(128),
    sessionStartIso: z.string().datetime(),
    maxSeats: z.number().int().min(1).max(500),
    reservedSeats: z.number().int().min(0).max(500),
    seatPriceCents: z.number().int().min(0).max(99999999).default(2500),
    currency: z.enum(["USD", "EUR", "GBP", "INR"]).default("USD"),
    waitlistEnabled: z.boolean().default(true),
    showAttendeeListToGuests: z.boolean().default(false),
    idempotencyKey: z.string().min(4).optional(),
    classNodes: z.array(z.string()).optional(),
    classEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  })
  .refine((v) => v.reservedSeats <= v.maxSeats, "Seat capacity exceeded");
const dynamicSeatingClassUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "SOLD_OUT", "COMPLETED", "CANCELLED", "DEGRADED_FALLBACK"]).optional(),
  reservedSeats: z.number().int().min(0).max(500).optional(),
});

type DynamicSeatingClassCreateInput = z.infer<typeof dynamicSeatingClassCreateSchema>;
type DynamicSeatingClassUpdateInput = z.infer<typeof dynamicSeatingClassUpdateSchema>;

interface DynamicSeatingClassPrismaDeps {
  prisma: Pick<AlcalenBatch15PrismaClient, "alcalenDynamicSeatingClassF72" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface DynamicSeatingEvaluation {
  remainingSeats: number;
  soldOut: boolean;
  occupancyPct: number;
  projectedGrossCents: number;
  rosterDigest: string;
  seatingTicketSignature: string;
}

function evaluateDynamicSeatingClass(
  tenantId: string,
  input: DynamicSeatingClassCreateInput,
  signingSecret: string
): DynamicSeatingEvaluation {
  const clampedReserved = Math.min(input.reservedSeats, input.maxSeats);
  const remainingSeats = Math.max(0, input.maxSeats - clampedReserved);
  const soldOut = remainingSeats === 0;
  const occupancyPct = Number(((clampedReserved / input.maxSeats) * 100).toFixed(2));
  const projectedGrossCents = clampedReserved * input.seatPriceCents;
  const canonical = `${tenantId}|${input.classTitle}|${input.sessionStartIso}|${input.maxSeats}|${clampedReserved}|${input.seatPriceCents}|${input.currency}`;
  const rosterDigest = createHash("sha256").update(canonical).digest("hex");
  const seatingTicketSignature = createHmac("sha256", signingSecret).update(rosterDigest).digest("hex");

  return {
    remainingSeats,
    soldOut,
    occupancyPct,
    projectedGrossCents,
    rosterDigest,
    seatingTicketSignature,
  };
}

function buildDynamicSeatingClassPayload(
  input: DynamicSeatingClassCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const evaluation = evaluateDynamicSeatingClass(tenantId, input, signingSecret);
  return {
    contractVersion: "internal.core.v1",
    featureId: "R18-F72",
    classTitle: input.classTitle,
    instructorUserId: input.instructorUserId,
    sessionStartIso: input.sessionStartIso,
    maxSeats: input.maxSeats,
    reservedSeats: Math.min(input.reservedSeats, input.maxSeats),
    seatPriceCents: input.seatPriceCents,
    currency: input.currency,
    waitlistEnabled: input.waitlistEnabled,
    showAttendeeListToGuests: input.showAttendeeListToGuests,
    remainingSeats: evaluation.remainingSeats,
    soldOut: evaluation.soldOut,
    occupancyPct: evaluation.occupancyPct,
    projectedGrossCents: evaluation.projectedGrossCents,
    rosterDigest: evaluation.rosterDigest,
    seatingTicketSignature: evaluation.seatingTicketSignature,
    degradedFallback: degraded,
  };
}

function createDynamicSeatingClassPrismaRouteHandlers(deps: DynamicSeatingClassPrismaDeps) {
  class SnapshotRepository extends PrismaAlcalenStateRepository {
    override createOrDeduplicate(params: Parameters<PrismaAlcalenStateRepository["createOrDeduplicate"]>[0]) {
      if (params.status === "ACTIVE" && params.payload.soldOut === true)
        return super.createOrDeduplicate({ ...params, status: "SOLD_OUT" });
      return super.createOrDeduplicate(params);
    }
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const current = await this.findActiveById(params.tenantId, params.id);
      if (!current) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (
        current.version !== params.expectedVersion ||
        current.status === "COMPLETED" ||
        current.status === "CANCELLED"
      )
        return conflict;
      const prior = JSON.parse(current.payloadJson);
      const merged = dynamicSeatingClassCreateSchema.safeParse({ ...prior, ...params.payload });
      if (!merged.success) return conflict;
      const input = merged.data;
      if (params.status === "SOLD_OUT" && input.reservedSeats !== input.maxSeats) return conflict;
      if (input.reservedSeats === input.maxSeats && (params.status === "ACTIVE" || !params.status))
        params = { ...params, status: "SOLD_OUT" };
      if (current.status === "SOLD_OUT" && input.reservedSeats < input.maxSeats && !params.status)
        params = { ...params, status: "ACTIVE" };
      const payload = buildDynamicSeatingClassPayload(
        input,
        params.tenantId,
        deps.signingSecret,
        prior.degradedFallback === true
      );
      return super.updateWithOptimisticLock({ ...params, payload });
    }
  }
  const repository = new SnapshotRepository(
    "R18-F72",
    deps.prisma.alcalenDynamicSeatingClassF72,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers({
    featureId: "R18-F72",
    eventType: "com.meridian.r18.dynamic_seating_paid_group_classes.v1",
    routePath: "/api/v2/alcalen/dynamic-seating-paid-group-classes",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: dynamicSeatingClassCreateSchema,
    updateSchema: dynamicSeatingClassUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.classNodes && input.classEdges ? { nodes: input.classNodes, edges: input.classEdges } : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildDynamicSeatingClassPayload(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  createDynamicSeatingClassPrismaRouteHandlers,
  dynamicSeatingClassCreateSchema,
  dynamicSeatingClassUpdateSchema,
  evaluateDynamicSeatingClass,
};
export type {
  DynamicSeatingClassCreateInput,
  DynamicSeatingClassPrismaDeps,
  DynamicSeatingClassUpdateInput,
  DynamicSeatingEvaluation,
};
