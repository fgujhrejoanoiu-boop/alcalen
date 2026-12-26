import { createHmac } from "node:crypto";
import type { PrismaTransaction } from "@calcom/prisma";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch1PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import { createAlcalenFeatureRouteHandlers } from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";
import { HeldBookingRepository } from "../booking-holds/held-repository";
import { reserveHosts } from "../booking-holds/lease";
import { selectEligibleHost } from "./assignment";

const weightedRoutingCreateSchema = z.object({
  poolName: z.string().trim().min(2).max(120),
  bookingUid: z.string().trim().min(1).max(128).optional(),
  hosts: z
    .array(
      z.object({
        hostId: z.string().trim().min(1).max(64),
        maxCapacity: z.number().int().min(1).max(500).optional(),
        rampFactor: z.number().min(0.1).max(1).optional(),
        weight: z.number().int().min(1).max(100),
        slaResponseMs: z.number().int().min(10).max(60000),
        cooldownUntilMs: z.number().int().min(0).optional(),
      })
    )
    .min(1)
    .max(50)
    .refine((hosts) => new Set(hosts.map((h) => h.hostId)).size === hosts.length, "Duplicate host"),
  slaTargetMs: z.number().int().min(10).max(60000).default(180),
  idempotencyKey: z.string().min(4).optional(),
  pipelineNodes: z.array(z.string()).optional(),
  pipelineEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const weightedRoutingUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "PAUSED", "DEGRADED_FALLBACK"]).optional(),
  slaTargetMs: z.never().optional(),
});

type WeightedRoutingCreateInput = z.infer<typeof weightedRoutingCreateSchema>;
type WeightedRoutingUpdateInput = z.infer<typeof weightedRoutingUpdateSchema>;

interface WeightedPrismaDeps {
  transaction?: PrismaTransaction;
  prisma: Pick<AlcalenBatch1PrismaClient, "alcalenCoreF01State" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
  nowMs?: () => number;
}

function createWeightedPrismaRouteHandlers(deps: WeightedPrismaDeps) {
  const repository = new HeldBookingRepository(
    deps.transaction,
    deps.signingSecret,
    "R18-F01",
    deps.prisma.alcalenCoreF01State,
    deps.prisma.alcalenUsageLedger
  );
  const nowFn = deps.nowMs ?? (() => Date.now());

  return createAlcalenFeatureRouteHandlers<WeightedRoutingCreateInput, WeightedRoutingUpdateInput>({
    featureId: "R18-F01",
    eventType: "com.meridian.r18.weighted_round_robin_sla_routing.v1",
    routePath: "/api/v2/alcalen/weighted-round-robin-sla-routing",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: weightedRoutingCreateSchema,
    updateSchema: weightedRoutingUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.pipelineNodes && input.pipelineEdges
        ? { nodes: input.pipelineNodes, edges: input.pipelineEdges }
        : null,
    prepareCreate: async (input, actor, payload) => {
      if (!input.bookingUid) return { ...payload, reservation: "preview" };
      const ids = input.hosts.map((host) => Number(host.hostId));
      const selection: Partial<ReturnType<typeof selectEligibleHost>> = {};
      const hold = await reserveHosts(
        deps.transaction,
        actor,
        input.bookingUid,
        ids,
        deps.signingSecret,
        (hosts, now) => {
          const eligible = hosts.map((host) => {
            const proposed = input.hosts[ids.indexOf(host.userId)];
            return {
              ...proposed,
              hostId: String(host.userId),
              weight: host.weight,
              activeLoad: host.activeLoad,
              lastAssignedAt: host.lastAssignedAt,
            };
          });
          const winner = selectEligibleHost(eligible, input.slaTargetMs, now);
          Object.assign(selection, winner);
          return winner.selectedHostId ? [Number(winner.selectedHostId)] : [];
        }
      );
      const selectedHostId = String(hold.heldHostIds[0]);
      const routingDigest = createHmac("sha256", deps.signingSecret)
        .update(JSON.stringify([actor.tenantId, input.poolName, input.bookingUid, selectedHostId]))
        .digest("hex");
      return {
        ...payload,
        ...hold,
        ...selection,
        allHostsCooledDown: false,
        selectedHostId,
        routingDigest,
        reservation: "held",
      };
    },
    computeDomainPayload: (input, actor, degraded) => {
      const selection = selectEligibleHost(input.hosts, input.slaTargetMs, nowFn());
      const allHostsCooledDown = selection.cooledDownCount === input.hosts.length;
      const routingDigest = createHmac("sha256", deps.signingSecret)
        .update(`${actor.tenantId}:${input.poolName}:${selection.selectedHostId ?? "none"}`)
        .digest("hex");
      return {
        poolName: input.poolName,
        slaTargetMs: input.slaTargetMs,
        hostCount: input.hosts.length,
        selectedHostId: selection.selectedHostId,
        cooledDownCount: selection.cooledDownCount,
        selectionScore: selection.selectionScore,
        effectiveWeight: selection.effectiveWeight,
        allHostsCooledDown,
        routingDigest,
        degradedFallback: degraded,
      };
    },
  });
}

export {
  createWeightedPrismaRouteHandlers,
  selectEligibleHost,
  weightedRoutingCreateSchema,
  weightedRoutingUpdateSchema,
};
export type { WeightedPrismaDeps, WeightedRoutingCreateInput, WeightedRoutingUpdateInput };
