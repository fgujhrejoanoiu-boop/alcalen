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

const ciQualityCreateSchema = z
  .object({
    pipelineId: z.string().min(2).max(128),
    commitSha: z.string().regex(/^[a-f0-9]{7,40}$/i),
    contractTestsPassed: z.number().int().min(0),
    contractTestsTotal: z.number().int().min(1),
    idorFuzzCasesPassed: z.number().int().min(0),
    idorFuzzCasesTotal: z.number().int().min(1),
    schemaDriftCount: z.number().int().min(0).default(0),
    runtimeSeconds: z.number().min(0).max(3600),
    idempotencyKey: z.string().min(4).optional(),
    stageNodes: z.array(z.string()).optional(),
    stageEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  })
  .refine(
    (data) =>
      data.contractTestsPassed <= data.contractTestsTotal &&
      data.idorFuzzCasesPassed <= data.idorFuzzCasesTotal &&
      Number.isSafeInteger(data.contractTestsTotal) &&
      Number.isSafeInteger(data.idorFuzzCasesTotal),
    "Invalid passing test count"
  );

const ciQualityUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "FAILED_GATE", "DEGRADED_FALLBACK"]).optional(),
  schemaDriftCount: z.never().optional(),
});

type CiQualityCreateInput = z.infer<typeof ciQualityCreateSchema>;
type CiQualityUpdateInput = z.infer<typeof ciQualityUpdateSchema>;

interface CiQualitySuitePrismaDeps {
  prisma: Pick<AlcalenBatch3PrismaClient, "alcalenCiQualitySnapshotF15" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function evaluateCiQualityGate(input: CiQualityCreateInput): {
  gateDecision: "PASSED" | "FAILED_GATE";
  slaRuntimeCompliant: boolean;
  reasons: string[];
} {
  const reasons: string[] = [];
  if (input.contractTestsPassed < input.contractTestsTotal) {
    reasons.push("CONTRACT_REGRESSION");
  }
  if (input.idorFuzzCasesPassed < input.idorFuzzCasesTotal) {
    reasons.push("IDOR_FUZZ_FAILURE");
  }
  if (input.schemaDriftCount > 0) {
    reasons.push("OPENAPI_PACT_SCHEMA_DRIFT");
  }
  const slaRuntimeCompliant = input.runtimeSeconds <= 480;
  if (!slaRuntimeCompliant) {
    reasons.push("CI_SLA_RUNTIME_EXCEEDED");
  }
  return {
    gateDecision: reasons.length === 0 ? "PASSED" : "FAILED_GATE",
    slaRuntimeCompliant,
    reasons,
  };
}

function createCiQualitySuitePrismaRouteHandlers(deps: CiQualitySuitePrismaDeps) {
  class DecisionRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      if (row.version !== params.expectedVersion || row.status === "FAILED_GATE")
        return { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (params.status === "FAILED_GATE")
        return super.updateWithOptimisticLock({
          ...params,
          payload: {
            gateDecision: "FAILED_GATE",
            failureReasons: ["MANUAL_FAILURE"],
            snapshotDigest: null,
            hermeticFixturesVerified: false,
          },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new DecisionRepository(
    "R18-F15",
    deps.prisma.alcalenCiQualitySnapshotF15,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<CiQualityCreateInput, CiQualityUpdateInput>({
    featureId: "R18-F15",
    eventType: "com.meridian.r18.automated_contract_load_regression_ci_suite.v1",
    routePath: "/api/v2/alcalen/automated-contract-load-regression-ci-suite",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: ciQualityCreateSchema,
    updateSchema: ciQualityUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.stageNodes && input.stageEdges ? { nodes: input.stageNodes, edges: input.stageEdges } : null,
    computeDomainPayload: (input, actor, degraded) => {
      const evaluation = evaluateCiQualityGate(input);
      const snapshotDigest = createHash("sha256")
        .update(
          JSON.stringify([
            actor.tenantId,
            input.pipelineId,
            input.commitSha,
            input.contractTestsPassed,
            input.contractTestsTotal,
            input.idorFuzzCasesPassed,
            input.idorFuzzCasesTotal,
            input.runtimeSeconds,
            input.schemaDriftCount,
            evaluation.gateDecision,
          ])
        )
        .digest("hex");
      return {
        contractVersion: "internal.core.v1",
        pipelineId: input.pipelineId,
        commitSha: input.commitSha,
        gateDecision: evaluation.gateDecision === "PASSED" ? "UNVERIFIED" : "FAILED_GATE",
        slaRuntimeCompliant: evaluation.slaRuntimeCompliant,
        failureReasons: evaluation.reasons,
        snapshotDigest,
        hermeticFixturesVerified: false,
        degradedFallback: degraded,
      };
    },
  });
}

export {
  ciQualityCreateSchema,
  ciQualityUpdateSchema,
  createCiQualitySuitePrismaRouteHandlers,
  evaluateCiQualityGate,
};
export type { CiQualityCreateInput, CiQualitySuitePrismaDeps, CiQualityUpdateInput };
