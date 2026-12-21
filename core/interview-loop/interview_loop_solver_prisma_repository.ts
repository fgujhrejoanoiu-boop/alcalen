import { createHash } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch9PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const interviewPanelSchema = z.object({
  panelId: z.string().trim().min(1).max(64),
  leadInterviewerId: z.string().trim().min(1).max(64),
  shadowInterviewerId: z.string().trim().min(1).max(64).optional(),
  durationMinutes: z.number().int().min(15).max(180),
});

const interviewLoopCreateSchema = z.object({
  requisitionId: z.string().min(1).max(128),
  candidateRefHash: z.string().min(8).max(128),
  panels: z
    .array(interviewPanelSchema)
    .min(1)
    .max(8)
    .refine(
      (v) =>
        new Set(v.map((p) => p.panelId)).size === v.length &&
        v.every((p) => p.leadInterviewerId !== p.shadowInterviewerId),
      "Duplicate panel or self-shadowing interviewer"
    ),
  breakMinutesBetweenPanels: z.number().int().min(0).max(60).default(15),
  candidatePiiTtlDays: z.number().int().min(1).max(365).default(30),
  solveLatencyMs: z.number().min(0).max(5000).default(165),
  idempotencyKey: z.string().min(4).optional(),
  loopNodes: z.array(z.string()).optional(),
  loopEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const interviewLoopUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "DEGRADED_FALLBACK"]).optional(),
  solveLatencyMs: z.number().min(0).max(5000).optional(),
});

type InterviewPanelInput = z.infer<typeof interviewPanelSchema>;
type InterviewLoopCreateInput = z.infer<typeof interviewLoopCreateSchema>;
type InterviewLoopUpdateInput = z.infer<typeof interviewLoopUpdateSchema>;

interface InterviewLoopSolverPrismaDeps {
  prisma: Pick<AlcalenBatch9PrismaClient, "alcalenInterviewLoopPlanF44" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function solveInterviewLoop(
  panels: readonly InterviewPanelInput[],
  breakMinutesBetweenPanels: number
): {
  totalDurationMinutes: number;
  shadowPanelCount: number;
  relaxationSuggested: boolean;
} {
  let totalDurationMinutes = 0;
  let shadowPanelCount = 0;
  for (let i = 0; i < panels.length; i += 1) {
    totalDurationMinutes += panels[i].durationMinutes;
    if (panels[i].shadowInterviewerId) {
      shadowPanelCount += 1;
    }
    if (i < panels.length - 1) {
      totalDurationMinutes += breakMinutesBetweenPanels;
    }
  }
  const relaxationSuggested = totalDurationMinutes > 360 || panels.length > 5;
  return { totalDurationMinutes, shadowPanelCount, relaxationSuggested };
}

function createInterviewLoopSolverPrismaRouteHandlers(deps: InterviewLoopSolverPrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      const measurement = params.payload.solveLatencyMs;
      if (typeof measurement === "number")
        return super.updateWithOptimisticLock({
          ...params,
          payload: { ...params.payload, slaCompliant: measurement < 400 },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new LifecycleRepository(
    "R18-F44",
    deps.prisma.alcalenInterviewLoopPlanF44,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<InterviewLoopCreateInput, InterviewLoopUpdateInput>({
    featureId: "R18-F44",
    eventType: "com.meridian.r18.multi_panel_interview_loop_dag_solver.v1",
    routePath: "/api/v2/alcalen/multi-panel-interview-loop-dag-solver",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: interviewLoopCreateSchema,
    updateSchema: interviewLoopUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.loopNodes && input.loopEdges ? { nodes: input.loopNodes, edges: input.loopEdges } : null,
    computeDomainPayload: (input, actor, degraded) => {
      const solved = solveInterviewLoop(input.panels, input.breakMinutesBetweenPanels);
      const loopScheduleDigest = createHash("sha256")
        .update(
          JSON.stringify([
            actor.tenantId,
            input.requisitionId,
            input.candidateRefHash,
            input.panels,
            input.breakMinutesBetweenPanels,
          ])
        )
        .digest("hex");
      return {
        contractVersion: "internal.core.v1",
        requisitionId: input.requisitionId,
        panelCount: input.panels.length,
        shadowPanelCount: solved.shadowPanelCount,
        totalDurationMinutes: solved.totalDurationMinutes,
        breakMinutesBetweenPanels: input.breakMinutesBetweenPanels,
        candidatePiiTtlDays: input.candidatePiiTtlDays,
        relaxationSuggested: solved.relaxationSuggested,
        solveLatencyMs: input.solveLatencyMs,
        slaTargetMs: 400,
        slaCompliant: input.solveLatencyMs < 400,
        loopScheduleDigest,
        degradedFallback: degraded,
      };
    },
  });
}

export {
  createInterviewLoopSolverPrismaRouteHandlers,
  interviewLoopCreateSchema,
  interviewLoopUpdateSchema,
  solveInterviewLoop,
};
export type {
  InterviewLoopCreateInput,
  InterviewLoopSolverPrismaDeps,
  InterviewLoopUpdateInput,
  InterviewPanelInput,
};
