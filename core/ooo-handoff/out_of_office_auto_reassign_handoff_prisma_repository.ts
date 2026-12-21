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

const oooAutoReassignHandoffCreateSchema = z.object({
  primaryHostUserId: z.string().trim().min(2).max(128),
  backupHostUserId: z.string().trim().min(2).max(128),
  oooStartIso: z.string().datetime(),
  oooEndIso: z.string().datetime(),
  affectedBookingCount: z.number().int().safe().min(0).default(0),
  handoffStrategy: z
    .enum(["round_robin_backup", "named_delegate", "queue_fallback"])
    .default("named_delegate"),
  notifyInvitees: z.boolean().default(true),
  reasonCode: z.enum(["pto", "sick_leave", "conference", "parental_leave"]).default("pto"),
  idempotencyKey: z.string().min(4).optional(),
  handoffNodes: z.array(z.string()).optional(),
  handoffEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const oooAutoReassignHandoffUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "REASSIGNED", "COMPLETED", "CANCELLED", "DEGRADED_FALLBACK"]).optional(),
  affectedBookingCount: z.number().int().safe().min(0).optional(),
});

type OooAutoReassignHandoffCreateInput = z.infer<typeof oooAutoReassignHandoffCreateSchema>;
type OooAutoReassignHandoffUpdateInput = z.infer<typeof oooAutoReassignHandoffUpdateSchema>;

interface OooAutoReassignHandoffPrismaDeps {
  prisma: Pick<AlcalenBatch15PrismaClient, "alcalenOooAutoReassignHandoffF73" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface OooHandoffPlanEvaluation {
  selfHandoffRejected: boolean;
  validWindow: boolean;
  oooDurationHours: number;
  handoffDigest: string;
  handoffSignature: string;
}

function evaluateOooHandoffPlan(
  tenantId: string,
  input: OooAutoReassignHandoffCreateInput,
  signingSecret: string
): OooHandoffPlanEvaluation {
  const selfHandoffRejected = input.primaryHostUserId === input.backupHostUserId;
  const startMs = Date.parse(input.oooStartIso);
  const endMs = Date.parse(input.oooEndIso);
  const validWindow = endMs > startMs;
  const oooDurationHours = validWindow ? Math.round(((endMs - startMs) / 3_600_000) * 100) / 100 : 0;

  const canonical = `${tenantId}|${input.primaryHostUserId}|${input.backupHostUserId}|${input.oooStartIso}|${input.oooEndIso}|${input.affectedBookingCount}|${input.handoffStrategy}|${input.reasonCode}`;
  const handoffDigest = createHash("sha256").update(canonical).digest("hex");
  const handoffSignature = createHmac("sha256", signingSecret).update(handoffDigest).digest("hex");

  return {
    selfHandoffRejected,
    validWindow,
    oooDurationHours,
    handoffDigest,
    handoffSignature,
  };
}

function buildOooHandoffPayload(
  input: OooAutoReassignHandoffCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const evaluation = evaluateOooHandoffPlan(tenantId, input, signingSecret);
  return {
    contractVersion: "internal.core.v1",
    featureId: "R18-F73",
    primaryHostUserId: input.primaryHostUserId,
    backupHostUserId: input.backupHostUserId,
    oooStartIso: input.oooStartIso,
    oooEndIso: input.oooEndIso,
    affectedBookingCount: input.affectedBookingCount,
    handoffStrategy: input.handoffStrategy,
    notifyInvitees: input.notifyInvitees,
    reasonCode: input.reasonCode,
    selfHandoffRejected: evaluation.selfHandoffRejected,
    validWindow: evaluation.validWindow,
    oooDurationHours: evaluation.oooDurationHours,
    handoffDigest: evaluation.handoffDigest,
    handoffSignature: evaluation.handoffSignature,
    degradedFallback: degraded,
  };
}

function createOooAutoReassignHandoffPrismaRouteHandlers(deps: OooAutoReassignHandoffPrismaDeps) {
  class SnapshotRepository extends PrismaAlcalenStateRepository {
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
      const merged = oooAutoReassignHandoffCreateSchema.safeParse({ ...prior, ...params.payload });
      if (!merged.success) return conflict;
      const input = merged.data;
      if (
        (params.status === "REASSIGNED" || params.status === "COMPLETED") &&
        (input.primaryHostUserId === input.backupHostUserId ||
          Date.parse(input.oooStartIso) >= Date.parse(input.oooEndIso))
      )
        return conflict;
      const payload = buildOooHandoffPayload(
        input,
        params.tenantId,
        deps.signingSecret,
        prior.degradedFallback === true
      );
      return super.updateWithOptimisticLock({ ...params, payload });
    }
  }
  const repository = new SnapshotRepository(
    "R18-F73",
    deps.prisma.alcalenOooAutoReassignHandoffF73,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers({
    featureId: "R18-F73",
    eventType: "com.meridian.r18.out_of_office_auto_reassign_handoff.v1",
    routePath: "/api/v2/alcalen/out-of-office-auto-reassign-handoff",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: oooAutoReassignHandoffCreateSchema,
    updateSchema: oooAutoReassignHandoffUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.handoffNodes && input.handoffEdges
        ? { nodes: input.handoffNodes, edges: input.handoffEdges }
        : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildOooHandoffPayload(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  createOooAutoReassignHandoffPrismaRouteHandlers,
  evaluateOooHandoffPlan,
  oooAutoReassignHandoffCreateSchema,
  oooAutoReassignHandoffUpdateSchema,
};
export type {
  OooAutoReassignHandoffCreateInput,
  OooAutoReassignHandoffPrismaDeps,
  OooAutoReassignHandoffUpdateInput,
  OooHandoffPlanEvaluation,
};
