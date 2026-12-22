import { createHmac } from "node:crypto";
import { z } from "zod";
import { signReview } from "../../api/mcp/review-proof";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch16PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import { verifyHmacSignature } from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  AlcalenDomainInvariantError,
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const ALLOWED_MCP_TOOLS = [
  "configure_routing_form",
  "assign_round_robin_pool",
  "propose_mutual_slots",
  "exec_reschedule_workflow",
  "sync_booking_to_crm",
] as const;

const autonomousNlExecutionCreateSchema = z.object({
  personaRole: z.enum(["revops_lead", "recruiting_coord", "consultant", "clinic_ops", "cs_vp"]),
  naturalLanguageIntent: z.string().min(8).max(1200),
  mcpTools: z.array(z.enum(ALLOWED_MCP_TOOLS)).min(1).max(5),
  respectCalendarBusy: z.boolean().default(true),
  noDoubleBookingLock: z.boolean().default(true),
  maxReschedulesPerBooking: z.number().int().min(1).max(3).default(3),
  currentRescheduleCount: z.number().int().min(0).default(0),
  mutatesHumanMeetingsOrWeights: z.boolean().default(false),
  hitlApproved: z.literal(false).default(false),
  idempotencyKey: z.string().min(4).optional(),
  planNodes: z.array(z.string()).optional(),
  planEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const autonomousNlExecutionUpdateSchema = z
  .object({
    id: z.string().min(1),
    expectedVersion: z.number().int().min(1),
    status: z.enum(["ACTIVE", "AWAITING_HITL", "ROLLED_BACK", "DEGRADED_FALLBACK"]).optional(),
    hitlApproved: z.never().optional(),
    review: z
      .object({ decision: z.enum(["APPROVE", "REJECT"]), naturalLanguageIntent: z.string().min(8).max(1200) })
      .strict()
      .optional(),
  })
  .strict()
  .refine((input) => !input.review || !input.status, "Submit a review independently of a status change");

type AutonomousNlExecutionCreateInput = z.infer<typeof autonomousNlExecutionCreateSchema>;
type AutonomousNlExecutionUpdateInput = z.infer<typeof autonomousNlExecutionUpdateSchema>;

interface AutonomousNlExecutionPrismaDeps {
  prisma: Pick<AlcalenBatch16PrismaClient, "alcalenAutonomousNlF80" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface AutonomousNlPlanEvaluation {
  dedupedTools: string[];
  hitlApprovalRequired: boolean;
  executionState: "READY_TO_EXECUTE" | "AWAITING_HITL";
  rollbackSnapshotDigest: string;
  auditSignature: string;
}

function evaluateAutonomousNlExecution(
  tenantId: string,
  input: AutonomousNlExecutionCreateInput,
  signingSecret: string
): AutonomousNlPlanEvaluation {
  if (!input.respectCalendarBusy || !input.noDoubleBookingLock) {
    throw new AlcalenDomainInvariantError(
      400,
      "R38_GUARDRAIL_VIOLATION",
      "R38 NL-intent caps require respectCalendarBusy=true and noDoubleBookingLock=true"
    );
  }
  if (
    input.currentRescheduleCount > input.maxReschedulesPerBooking ||
    (input.mcpTools.includes("exec_reschedule_workflow") &&
      input.currentRescheduleCount >= input.maxReschedulesPerBooking)
  ) {
    throw new AlcalenDomainInvariantError(
      400,
      "MAX_RESCHEDULES_EXCEEDED",
      `Reschedule count (${input.currentRescheduleCount}) exceeds cap (${input.maxReschedulesPerBooking})`
    );
  }

  const dedupedTools = Array.from(new Set(input.mcpTools));
  const hitlApprovalRequired =
    input.mutatesHumanMeetingsOrWeights || dedupedTools.some((tool) => tool !== "propose_mutual_slots");
  const executionState = hitlApprovalRequired && !input.hitlApproved ? "AWAITING_HITL" : "READY_TO_EXECUTE";

  const canonical = `${tenantId}|${input.personaRole}|${dedupedTools.join(",")}|${executionState}|${input.currentRescheduleCount}/${input.maxReschedulesPerBooking}`;
  const rollbackSnapshotDigest = createHmac("sha256", signingSecret)
    .update(
      JSON.stringify([
        canonical,
        input.naturalLanguageIntent,
        input.respectCalendarBusy,
        input.noDoubleBookingLock,
      ])
    )
    .digest("hex");
  const auditSignature = createHmac("sha256", signingSecret)
    .update(`${tenantId}|${rollbackSnapshotDigest}`)
    .digest("hex");

  return {
    dedupedTools,
    hitlApprovalRequired,
    executionState,
    rollbackSnapshotDigest,
    auditSignature,
  };
}

function verifyAutonomousExecutionSignature(
  tenantId: string,
  rollbackSnapshotDigest: string,
  signatureHex: string,
  signingSecret: string
): boolean {
  return verifyHmacSignature(`${tenantId}|${rollbackSnapshotDigest}`, signatureHex, signingSecret);
}

function buildAutonomousNlPayload(
  input: AutonomousNlExecutionCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const evaluation = evaluateAutonomousNlExecution(tenantId, input, signingSecret);
  return {
    contractVersion: "internal.core.v1",
    featureId: "R18-F80",
    personaRole: input.personaRole,

    mcpTools: evaluation.dedupedTools,
    respectCalendarBusy: input.respectCalendarBusy,
    noDoubleBookingLock: input.noDoubleBookingLock,
    maxReschedulesPerBooking: input.maxReschedulesPerBooking,
    currentRescheduleCount: input.currentRescheduleCount,
    hitlApprovalRequired: evaluation.hitlApprovalRequired,
    hitlApproved: input.hitlApproved,
    executionState: evaluation.executionState,
    rollbackSnapshotDigest: evaluation.rollbackSnapshotDigest,
    auditSignature: evaluation.auditSignature,
    degradedFallback: degraded,
  };
}

function evaluateReview(
  tenantId: string,
  id: string,
  expectedVersion: number,
  reviewerId: string | undefined,
  stored: Record<string, unknown>,
  review: NonNullable<AutonomousNlExecutionUpdateInput["review"]>,
  secret: string
) {
  if (!reviewerId || typeof stored.requesterId !== "string" || stored.requesterId === reviewerId)
    throw new AlcalenDomainInvariantError(
      403,
      "INDEPENDENT_REVIEW_REQUIRED",
      "A separate administrator must review the plan"
    );
  const parsed = autonomousNlExecutionCreateSchema.safeParse({
    ...stored,
    naturalLanguageIntent: review.naturalLanguageIntent,
    mutatesHumanMeetingsOrWeights: stored.hitlApprovalRequired,
  });
  if (
    !parsed.success ||
    stored.degradedFallback ||
    stored.executionState !== "AWAITING_HITL" ||
    !stored.hitlApprovalRequired
  )
    return null;
  const checked = evaluateAutonomousNlExecution(tenantId, parsed.data, secret);
  if (
    checked.rollbackSnapshotDigest !== stored.rollbackSnapshotDigest ||
    checked.auditSignature !== stored.auditSignature
  )
    return null;
  const receipt = signReview(
    {
      kind: "plan",
      tenantId,
      id,
      expectedVersion,
      requesterId: stored.requesterId,
      reviewerId,
      operation: checked.rollbackSnapshotDigest,
      decision: review.decision,
    },
    secret
  );
  const approved = review.decision === "APPROVE";
  return {
    ...receipt,
    hitlApproved: approved,
    executionState: approved ? "APPROVED_PENDING_DISPATCH" : "REJECTED",
  };
}
function planHandlers(deps: AutonomousNlExecutionPrismaDeps, reviewing = false) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    reviewerId?: string;
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      if (row.status === "ROLLED_BACK") return conflict;
      const stored = JSON.parse(row.payloadJson);
      if (stored.executionState === "REJECTED") return conflict;
      if (params.payload.review) {
        if (row.status !== "AWAITING_HITL") return conflict;
        const review = params.payload.review as NonNullable<AutonomousNlExecutionUpdateInput["review"]>;
        const decision = evaluateReview(
          params.tenantId,
          row.id,
          row.version,
          this.reviewerId,
          stored,
          review,
          deps.signingSecret
        );
        if (!decision) return conflict;
        return super.updateWithOptimisticLock({
          ...params,
          status: decision.hitlApproved ? "APPROVED" : "REJECTED",
          payload: decision,
        });
      }
      if (params.status === "ROLLED_BACK")
        return super.updateWithOptimisticLock({
          ...params,
          payload: {
            mcpTools: [],
            hitlApproved: false,
            executionState: "CANCELLED_BEFORE_EXECUTION",
            rollbackSnapshotDigest: null,
            auditSignature: null,
            decisionProof: null,
          },
        });
      if (stored.hitlApproved) return conflict;
      if (row.status === "AWAITING_HITL" && params.status === "ACTIVE") return conflict;
      if (params.status === "AWAITING_HITL" && !stored.hitlApprovalRequired) return conflict;
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new LifecycleRepository(
    "R18-F80",
    deps.prisma.alcalenAutonomousNlF80,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers({
    featureId: "R18-F80",
    eventType: "com.meridian.r18.autonomous_nl_ai_execution.v1",
    routePath: "/api/v2/alcalen/autonomous-nl-execution",
    repository,
    resolveAuth: async (req) => {
      if (!reviewing) return deps.resolveAuth(req);
      const auth = await deps.resolveAuth({ ...req, requiredRoles: ["admin"] });
      if (auth.ok) repository.reviewerId = auth.actor.actorId;
      return auth;
    },
    signingSecret: deps.signingSecret,
    createSchema: autonomousNlExecutionCreateSchema,
    updateSchema: autonomousNlExecutionUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.planNodes && input.planEdges ? { nodes: input.planNodes, edges: input.planEdges } : null,
    computeDomainPayload: (input, actor, degraded) => ({
      ...buildAutonomousNlPayload(input, actor.tenantId, deps.signingSecret, degraded),
      requesterId: actor.actorId,
    }),
  });
}

function createAutonomousNlExecutionPrismaRouteHandlers(deps: AutonomousNlExecutionPrismaDeps) {
  const base = planHandlers(deps);
  const patch = (request: Request) =>
    planHandlers({ ...deps, rateLimiter: base.limiter, circuitBreaker: base.circuit }, true).PATCH(request);
  return { ...base, PATCH: patch };
}
export {
  ALLOWED_MCP_TOOLS,
  autonomousNlExecutionCreateSchema,
  autonomousNlExecutionUpdateSchema,
  createAutonomousNlExecutionPrismaRouteHandlers,
  evaluateAutonomousNlExecution,
  verifyAutonomousExecutionSignature,
};
export type {
  AutonomousNlExecutionCreateInput,
  AutonomousNlExecutionPrismaDeps,
  AutonomousNlExecutionUpdateInput,
  AutonomousNlPlanEvaluation,
};
