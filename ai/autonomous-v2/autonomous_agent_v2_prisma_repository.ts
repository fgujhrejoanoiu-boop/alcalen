import { createHmac } from "node:crypto";
import { z } from "zod";
import { signReview } from "../../api/mcp/review-proof";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch7PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  AlcalenDomainInvariantError,
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const planStepSchema = z.object({
  stepId: z.string().min(1).max(64),
  phase: z.enum(["plan", "act", "observe", "verify"]),
  toolName: z.string().min(1).max(64),
  estimatedTokens: z.number().int().min(1).max(50000),
});

const autonomousAgentV2CreateSchema = z.object({
  goalPrompt: z.string().min(4).max(512),
  maxSteps: z.number().int().min(1).max(25).default(8),
  tokenBudget: z.number().int().min(500).max(200000).default(16000),
  steps: z
    .array(planStepSchema)
    .min(1)
    .max(25)
    .refine((list) => new Set(list.map((s) => s.stepId)).size === list.length, "Duplicate plan step"),
  sandboxSpinUpMs: z.number().min(0).max(10000).default(620),
  idempotencyKey: z.string().min(4).optional(),
  planNodes: z.array(z.string()).optional(),
  planEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const autonomousAgentV2UpdateSchema = z
  .object({
    id: z.string().min(1),
    expectedVersion: z.number().int().min(1),
    status: z.enum(["ACTIVE", "BUDGET_HALTED", "DEGRADED_FALLBACK"]).optional(),
    sandboxSpinUpMs: z.number().min(0).max(10000).optional(),
    review: z
      .object({ decision: z.enum(["APPROVE", "REJECT"]), goalPrompt: z.string().min(4).max(512) })
      .strict()
      .optional(),
  })
  .strict()
  .refine(
    (r) => !r.review || (!r.status && r.sandboxSpinUpMs === undefined),
    "Review the plan separately from lifecycle changes"
  );

type AutonomousAgentV2CreateInput = z.infer<typeof autonomousAgentV2CreateSchema>;
type AutonomousAgentV2UpdateInput = z.infer<typeof autonomousAgentV2UpdateSchema>;

interface AutonomousAgentV2PrismaDeps {
  prisma: Pick<AlcalenBatch7PrismaClient, "alcalenAutonomousAgentRunF35" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function evaluateBoundedPlanGraph(
  steps: readonly z.infer<typeof planStepSchema>[],
  maxSteps: number,
  tokenBudget: number
): {
  executedSteps: number;
  consumedTokens: number;
  withinBounds: boolean;
  haltReason: "NONE" | "STEP_LIMIT_EXCEEDED" | "TOKEN_BUDGET_EXCEEDED";
} {
  let consumedTokens = 0;
  for (const step of steps) {
    consumedTokens += step.estimatedTokens;
  }
  if (steps.length > maxSteps) {
    return {
      executedSteps: maxSteps,
      consumedTokens,
      withinBounds: false,
      haltReason: "STEP_LIMIT_EXCEEDED",
    };
  }
  if (consumedTokens > tokenBudget) {
    return {
      executedSteps: steps.length,
      consumedTokens,
      withinBounds: false,
      haltReason: "TOKEN_BUDGET_EXCEEDED",
    };
  }
  return {
    executedSteps: steps.length,
    consumedTokens,
    withinBounds: true,
    haltReason: "NONE",
  };
}

function planDigest(
  tenantId: string,
  requesterId: string,
  input: AutonomousAgentV2CreateInput,
  secret: string
) {
  return createHmac("sha256", secret)
    .update(
      JSON.stringify([
        tenantId,
        requesterId,
        input.goalPrompt,
        input.steps,
        input.maxSteps,
        input.tokenBudget,
      ])
    )
    .digest("hex");
}
function proposeAgentPlan(
  input: AutonomousAgentV2CreateInput,
  actor: { tenantId: string; actorId: string },
  degraded: boolean,
  secret: string
) {
  const planEval = evaluateBoundedPlanGraph(input.steps, input.maxSteps, input.tokenBudget);
  if (!planEval.withinBounds)
    throw new AlcalenDomainInvariantError(422, planEval.haltReason, "Plan exceeds execution limits");
  const executionTraceDigest = planDigest(actor.tenantId, actor.actorId, input, secret);
  return {
    requesterId: actor.actorId,
    contractVersion: "internal.core.v1",
    approvalRequired: input.steps.some((s) => s.phase === "act"),
    steps: input.steps,
    executionState: "PROPOSED",
    maxSteps: input.maxSteps,
    tokenBudget: input.tokenBudget,
    executedSteps: 0,
    consumedTokens: 0,
    estimatedTokens: planEval.consumedTokens,
    withinBounds: planEval.withinBounds,
    haltReason: planEval.haltReason,
    sandboxSpinUpMs: input.sandboxSpinUpMs,
    slaTargetSpinUpMs: 1500,
    slaCompliant: input.sandboxSpinUpMs < 1500,
    executionTraceDigest,
    degradedFallback: degraded,
  };
}
function agentHandlers(deps: AutonomousAgentV2PrismaDeps, reviewing = false) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    supervisor?: string;
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      if (row.status === "BUDGET_HALTED") return conflict;
      const stored = JSON.parse(row.payloadJson);
      if (stored.executionState === "REJECTED") return conflict;
      if (params.payload.review) {
        const reviewerId = this.supervisor;
        const requesterId = stored.requesterId;
        if (!reviewerId || typeof requesterId !== "string" || reviewerId === requesterId)
          throw new AlcalenDomainInvariantError(
            403,
            "INDEPENDENT_REVIEW_REQUIRED",
            "A separate administrator must review the plan"
          );
        if (
          row.status !== "ACTIVE" ||
          stored.executionState !== "PROPOSED" ||
          stored.degradedFallback ||
          stored.withinBounds !== true
        )
          return conflict;
        const review = params.payload.review as NonNullable<AutonomousAgentV2UpdateInput["review"]>;
        const input = autonomousAgentV2CreateSchema.safeParse({ ...stored, goalPrompt: review.goalPrompt });
        if (!input.success || !input.data.steps.some((step) => step.phase === "act")) return conflict;
        const operation = planDigest(params.tenantId, requesterId, input.data, deps.signingSecret);
        if (operation !== stored.executionTraceDigest) return conflict;
        const receipt = signReview(
          {
            kind: "plan",
            tenantId: params.tenantId,
            id: row.id,
            expectedVersion: row.version,
            requesterId,
            reviewerId,
            operation,
            decision: review.decision,
          },
          deps.signingSecret
        );
        return super.updateWithOptimisticLock({
          ...params,
          payload: {
            ...receipt,
            decision: review.decision,
            executionState: review.decision === "APPROVE" ? "APPROVED_PENDING_DISPATCH" : "REJECTED",
          },
        });
      }
      if (stored.executionState === "APPROVED_PENDING_DISPATCH" && params.status !== "BUDGET_HALTED")
        return conflict;
      const elapsed = params.payload.sandboxSpinUpMs;
      const halted = params.status === "BUDGET_HALTED";
      return super.updateWithOptimisticLock({
        ...params,
        payload: {
          ...params.payload,
          ...(typeof elapsed === "number" ? { slaCompliant: elapsed < 1500 } : {}),
          ...(halted
            ? {
                executionState: "BUDGET_HALTED",
                withinBounds: false,
                haltReason: "BUDGET_HALTED",
                executionTraceDigest: null,
                decisionProof: null,
                decision: null,
              }
            : {}),
        },
      });
    }
  }
  const repository = new LifecycleRepository(
    "R18-F35",
    deps.prisma.alcalenAutonomousAgentRunF35,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<AutonomousAgentV2CreateInput, AutonomousAgentV2UpdateInput>({
    featureId: "R18-F35",
    eventType: "com.meridian.r18.self_optimizing_autonomous_domain_agent_v2.v1",
    routePath: "/api/v2/alcalen/self-optimizing-autonomous-domain-agent-v2",
    repository,
    resolveAuth: async (req) => {
      const auth = await deps.resolveAuth(req);
      if (reviewing && auth.ok && auth.actor.roles.includes("admin"))
        repository.supervisor = auth.actor.actorId;
      return auth;
    },
    signingSecret: deps.signingSecret,
    createSchema: autonomousAgentV2CreateSchema,
    updateSchema: autonomousAgentV2UpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.planNodes && input.planEdges ? { nodes: input.planNodes, edges: input.planEdges } : null,
    computeDomainPayload: (input, actor, degraded) =>
      proposeAgentPlan(input, actor, degraded, deps.signingSecret),
  });
}

function createAutonomousAgentV2PrismaRouteHandlers(deps: AutonomousAgentV2PrismaDeps) {
  const base = agentHandlers(deps);
  // Keep each reviewer identity local to its own request, sharing only the quota and circuit.
  const patch = (request: Request) =>
    agentHandlers({ ...deps, rateLimiter: base.limiter, circuitBreaker: base.circuit }, true).PATCH(request);
  return { ...base, PATCH: patch };
}
export {
  autonomousAgentV2CreateSchema,
  autonomousAgentV2UpdateSchema,
  createAutonomousAgentV2PrismaRouteHandlers,
  evaluateBoundedPlanGraph,
};
export type { AutonomousAgentV2CreateInput, AutonomousAgentV2PrismaDeps, AutonomousAgentV2UpdateInput };
