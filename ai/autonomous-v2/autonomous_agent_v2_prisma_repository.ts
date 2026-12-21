import { createHmac } from "node:crypto";
import { z } from "zod";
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

const autonomousAgentV2UpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "BUDGET_HALTED", "DEGRADED_FALLBACK"]).optional(),
  sandboxSpinUpMs: z.number().min(0).max(10000).optional(),
});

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

function createAutonomousAgentV2PrismaRouteHandlers(deps: AutonomousAgentV2PrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      if (row.status === "BUDGET_HALTED") return conflict;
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
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: autonomousAgentV2CreateSchema,
    updateSchema: autonomousAgentV2UpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.planNodes && input.planEdges ? { nodes: input.planNodes, edges: input.planEdges } : null,
    computeDomainPayload: (input, actor, degraded) => {
      const planEval = evaluateBoundedPlanGraph(input.steps, input.maxSteps, input.tokenBudget);
      if (!planEval.withinBounds)
        throw new AlcalenDomainInvariantError(422, planEval.haltReason, "Plan exceeds execution limits");
      const executionTraceDigest = createHmac("sha256", deps.signingSecret)
        .update(
          JSON.stringify([
            actor.tenantId,
            actor.actorId,
            input.goalPrompt,
            input.steps,
            input.maxSteps,
            input.tokenBudget,
          ])
        )
        .digest("hex");
      return {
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
    },
  });
}

export {
  autonomousAgentV2CreateSchema,
  autonomousAgentV2UpdateSchema,
  createAutonomousAgentV2PrismaRouteHandlers,
  evaluateBoundedPlanGraph,
};
export type { AutonomousAgentV2CreateInput, AutonomousAgentV2PrismaDeps, AutonomousAgentV2UpdateInput };
