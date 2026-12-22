import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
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

const APPROVED_OPEN_WEIGHT_MODELS: Readonly<Record<string, { license: string; modality: string }>> = {
  "Qwen3.5-4B": { license: "Apache-2.0", modality: "dialogue_slot_slm" },
  "Qwen3.5-9B": { license: "Apache-2.0", modality: "dialogue_slot_slm" },
  "Qwen3-30B-A3B": { license: "Apache-2.0", modality: "routing_policy_moe" },
  "TabPFN-2": { license: "Prior-Labs-Apache-2.0", modality: "no_show_ml" },
  LightGBM: { license: "MIT", modality: "no_show_ml" },
  "Chronos-2": { license: "Apache-2.0", modality: "capacity_ts_fm" },
  "Qwen3Guard-Stream": { license: "Apache-2.0", modality: "anti_spam_guard" },
};

const QUARANTINED_NON_COMMERCIAL_MODELS = new Set<string>([
  "TabPFN-2.5",
  "TabPFN-3.0",
  "TabPFN-3.5",
  "TimesFM-3.0",
  "Qwen3.8-Max",
  "Qwen3.8-Flash-Next",
]);

const openWeightModelResearchCreateSchema = z.object({
  deploymentCombo: z.enum(["budget_l4", "balanced_a40", "enterprise_l40s"]),
  selectedModels: z.array(z.string().min(2)).min(1).max(10),
  sglangFsmJsonEnabled: z.boolean().default(true),
  weeklyLightgbmRetrainEnabled: z.boolean().default(true),
  offlineDeterministicFallback: z.boolean().default(true),
  estimatedCostPer1kBookingsUsd: z.number().min(0.01).max(5).default(0.12),
  targetGrossMarginPct: z.number().min(0).max(100).default(96.5),
  idempotencyKey: z.string().min(4).optional(),
  pipelineNodes: z.array(z.string()).optional(),
  pipelineEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const openWeightModelResearchUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "BENCHMARKING", "QUARANTINED", "DEGRADED_FALLBACK"]).optional(),
  sglangFsmJsonEnabled: z.boolean().optional(),
  estimatedCostPer1kBookingsUsd: z.number().min(0.01).max(5).optional(),
});

type OpenWeightModelResearchCreateInput = z.infer<typeof openWeightModelResearchCreateSchema>;
type OpenWeightModelResearchUpdateInput = z.infer<typeof openWeightModelResearchUpdateSchema>;

interface OpenWeightModelResearchPrismaDeps {
  prisma: Pick<AlcalenBatch16PrismaClient, "alcalenAiModelResearchF79" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface ModelMatrixEvaluation {
  dedupedModels: string[];
  licenseMatrix: Array<{ model: string; license: string; modality: string }>;
  commercialLicenseVerified: boolean;
  unitEconomicsSlaMet: boolean;
  matrixDigest: string;
  attestationSignature: string;
}

function evaluateOpenWeightModelMatrix(
  tenantId: string,
  input: OpenWeightModelResearchCreateInput,
  signingSecret: string
): ModelMatrixEvaluation {
  const dedupedModels = Array.from(new Set(input.selectedModels.map((m) => m.trim())));
  for (const model of dedupedModels) {
    if (QUARANTINED_NON_COMMERCIAL_MODELS.has(model)) {
      throw new AlcalenDomainInvariantError(
        400,
        "QUARANTINED_MODEL_LICENSE",
        `Model "${model}" is quarantined due to non-commercial or MaaS-restricted weights`
      );
    }
    if (!Object.getOwnPropertyDescriptor(APPROVED_OPEN_WEIGHT_MODELS, model)) {
      throw new AlcalenDomainInvariantError(
        400,
        "UNAPPROVED_OPEN_WEIGHT_MODEL",
        `Model "${model}" is not in the commercial-safe weight-audited matrix`
      );
    }
  }

  const licenseMatrix = dedupedModels.map((model) => ({
    model,
    license: APPROVED_OPEN_WEIGHT_MODELS[model].license,
    modality: APPROVED_OPEN_WEIGHT_MODELS[model].modality,
  }));

  const unitEconomicsSlaMet = input.estimatedCostPer1kBookingsUsd <= 0.18 && input.targetGrossMarginPct >= 96;
  const canonical = JSON.stringify([
    tenantId,
    input.deploymentCombo,
    licenseMatrix,
    input.sglangFsmJsonEnabled,
    input.offlineDeterministicFallback,
    input.weeklyLightgbmRetrainEnabled,
    input.estimatedCostPer1kBookingsUsd,
    input.targetGrossMarginPct,
  ]);
  const matrixDigest = createHash("sha256").update(canonical).digest("hex");
  const attestationSignature = createHmac("sha256", signingSecret)
    .update(`${tenantId}|${matrixDigest}`)
    .digest("hex");

  return {
    dedupedModels,
    licenseMatrix,
    commercialLicenseVerified: false,
    unitEconomicsSlaMet,
    matrixDigest,
    attestationSignature,
  };
}

function verifyModelMatrixAttestation(
  tenantId: string,
  matrixDigest: string,
  signatureHex: string,
  signingSecret: string
): boolean {
  return verifyHmacSignature(`${tenantId}|${matrixDigest}`, signatureHex, signingSecret);
}

function buildOpenWeightModelPayload(
  input: OpenWeightModelResearchCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const evaluation = evaluateOpenWeightModelMatrix(tenantId, input, signingSecret);
  return {
    contractVersion: "internal.core.v1",
    featureId: "R18-F79",
    deploymentCombo: input.deploymentCombo,
    selectedModels: evaluation.dedupedModels,
    licenseMatrix: evaluation.licenseMatrix,
    catalogPolicyMatched: true,
    commercialLicenseVerified: evaluation.commercialLicenseVerified,
    sglangFsmJsonEnabled: input.sglangFsmJsonEnabled,
    weeklyLightgbmRetrainEnabled: input.weeklyLightgbmRetrainEnabled,
    offlineDeterministicFallback: input.offlineDeterministicFallback,
    estimatedCostPer1kBookingsUsd: input.estimatedCostPer1kBookingsUsd,
    targetGrossMarginPct: input.targetGrossMarginPct,
    unitEconomicsSlaMet: evaluation.unitEconomicsSlaMet,
    matrixDigest: evaluation.matrixDigest,
    attestationSignature: evaluation.attestationSignature,
    degradedFallback: degraded,
  };
}

function createOpenWeightAiModelResearchPrismaRouteHandlers(deps: OpenWeightModelResearchPrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      if (row.status === "QUARANTINED") return conflict;
      if (params.status === "QUARANTINED")
        return super.updateWithOptimisticLock({
          ...params,
          payload: {
            commercialLicenseVerified: false,
            catalogPolicyMatched: false,
            attestationSignature: null,
            matrixDigest: null,
            unitEconomicsSlaMet: false,
          },
        });
      const old = JSON.parse(row.payloadJson);
      const parsed = openWeightModelResearchCreateSchema.safeParse({ ...old, ...params.payload });
      if (!parsed.success) return conflict;
      const payload = buildOpenWeightModelPayload(
        parsed.data,
        params.tenantId,
        deps.signingSecret,
        old.degradedFallback === true
      );
      return super.updateWithOptimisticLock({ ...params, payload });
    }
  }
  const repository = new LifecycleRepository(
    "R18-F79",
    deps.prisma.alcalenAiModelResearchF79,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers({
    featureId: "R18-F79",
    eventType: "com.meridian.r18.open_weight_ai_model_research.v1",
    routePath: "/api/v2/alcalen/open-weight-ai-model-registry",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: openWeightModelResearchCreateSchema,
    updateSchema: openWeightModelResearchUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.pipelineNodes && input.pipelineEdges
        ? { nodes: input.pipelineNodes, edges: input.pipelineEdges }
        : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildOpenWeightModelPayload(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  APPROVED_OPEN_WEIGHT_MODELS,
  QUARANTINED_NON_COMMERCIAL_MODELS,
  createOpenWeightAiModelResearchPrismaRouteHandlers,
  evaluateOpenWeightModelMatrix,
  openWeightModelResearchCreateSchema,
  openWeightModelResearchUpdateSchema,
  verifyModelMatrixAttestation,
};
export type {
  ModelMatrixEvaluation,
  OpenWeightModelResearchCreateInput,
  OpenWeightModelResearchPrismaDeps,
  OpenWeightModelResearchUpdateInput,
};
