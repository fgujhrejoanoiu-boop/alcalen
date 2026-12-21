import { createHash } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch5PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const LOCAL_EVALUATION_SLA_MS = 2;
const BUCKET_SPACE_SIZE = 10000;
const CONTRACT_VERSION = "contracts.telemetry.otel.v1";

const featureFlagStatusSchema = z.enum(["ACTIVE", "PAUSED", "KILLED", "ROLLED_OUT", "ARCHIVED"]);

const variantAllocationSchema = z.object({
  key: z.string().trim().min(1).max(128),
  weightBps: z.number().int().min(0).max(BUCKET_SPACE_SIZE),
});

const r16FeatureFlagCreateSchema = z.object({
  flagKey: z.string().min(2),
  subjectKey: z.string().min(1),
  environment: z.enum(["production", "staging", "development"]).default("production"),
  rolloutPercentage: z.number().min(0).max(100),
  killSwitchEnabled: z.boolean().default(false),
  variants: z
    .array(variantAllocationSchema)
    .min(1)
    .max(100)
    .refine(
      (v) =>
        new Set(v.map((c) => c.key)).size === v.length &&
        v.reduce((t, c) => t + c.weightBps, 0) === BUCKET_SPACE_SIZE,
      "Invalid flag allocation"
    )
    .default([
      { key: "control", weightBps: 5000 },
      { key: "treatment", weightBps: 5000 },
    ]),
  evaluationLatencyMs: z.number().min(0).default(0.4),
  sdkVersion: z.string().min(1).default("growthbook-sdk-v1"),
  targetingRules: z.array(z.string().min(1)).default([]),
  idempotencyKey: z.string().min(4).optional(),
  prerequisiteNodes: z.array(z.string()).optional(),
  prerequisiteEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const r16FeatureFlagUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: featureFlagStatusSchema.optional(),
  rolloutPercentage: z.number().min(0).max(100).optional(),
  killSwitchEnabled: z.boolean().optional(),
  evaluationLatencyMs: z.number().min(0).optional(),
});

type FeatureFlagStatus = z.infer<typeof featureFlagStatusSchema>;
type VariantAllocation = z.infer<typeof variantAllocationSchema>;
type R16FeatureFlagCreateInput = z.infer<typeof r16FeatureFlagCreateSchema>;
type R16FeatureFlagUpdateInput = z.infer<typeof r16FeatureFlagUpdateSchema>;

interface StickyBucketAssignment {
  bucket: number;
  inRollout: boolean;
  assignedVariant: string;
  killSwitchApplied: boolean;
  bucketDigest: string;
}

interface R16FeatureFlagsPrismaDeps {
  prisma: Pick<AlcalenBatch5PrismaClient, "alcalenExperimentAssignmentF25" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function computeStickyBucket(
  tenantId: string,
  flagKey: string,
  subjectKey: string
): {
  bucket: number;
  digest: string;
} {
  const digest = createHash("sha256")
    .update(JSON.stringify([tenantId, flagKey, subjectKey]))
    .digest("hex");
  const bucket = Number.parseInt(digest.slice(0, 8), 16) % BUCKET_SPACE_SIZE;
  return { bucket, digest };
}

function selectVariantFromBucket(
  bucket: number,
  rolloutBps: number,
  variants: readonly VariantAllocation[]
): string {
  if (rolloutBps <= 0 || variants.length === 0) {
    return "control";
  }
  const totalWeight = variants.reduce((sum, variant) => sum + variant.weightBps, 0);
  if (totalWeight <= 0) {
    return "control";
  }
  const scaledPosition = Math.floor((bucket * totalWeight) / rolloutBps);
  let cursor = 0;
  for (const variant of variants) {
    cursor += variant.weightBps;
    if (scaledPosition < cursor) {
      return variant.key;
    }
  }
  return variants[variants.length - 1].key;
}

function evaluateStickyBucketAssignment(
  tenantId: string,
  input: R16FeatureFlagCreateInput
): StickyBucketAssignment {
  const { bucket, digest } = computeStickyBucket(tenantId, input.flagKey, input.subjectKey);
  if (input.killSwitchEnabled) {
    return {
      bucket,
      inRollout: false,
      assignedVariant: "control",
      killSwitchApplied: true,
      bucketDigest: digest,
    };
  }
  const rolloutBps = Math.round(input.rolloutPercentage * 100);
  const inRollout = bucket < rolloutBps;
  if (!inRollout) {
    return {
      bucket,
      inRollout: false,
      assignedVariant: "control",
      killSwitchApplied: false,
      bucketDigest: digest,
    };
  }
  const assignedVariant = selectVariantFromBucket(bucket, rolloutBps, input.variants);
  return {
    bucket,
    inRollout: true,
    assignedVariant,
    killSwitchApplied: false,
    bucketDigest: digest,
  };
}

function buildFeatureFlagEvaluationPayload(
  input: R16FeatureFlagCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const assignment = evaluateStickyBucketAssignment(tenantId, input);
  const normalizedRules = Array.from(new Set(input.targetingRules)).sort();
  const evaluationSlaCompliant = input.evaluationLatencyMs < LOCAL_EVALUATION_SLA_MS;
  const canonicalPayload = JSON.stringify({
    tenantId,
    contractVersion: CONTRACT_VERSION,
    flagKey: input.flagKey,
    subjectKey: input.subjectKey,
    environment: input.environment,
    bucket: assignment.bucket,
    assignedVariant: assignment.assignedVariant,
    killSwitchApplied: assignment.killSwitchApplied,
    rolloutPercentage: input.rolloutPercentage,
    targetingRules: normalizedRules,
  });
  const evaluationManifestDigest = createHash("sha256")
    .update(`${canonicalPayload}:${signingSecret}`)
    .digest("hex");

  return {
    contractVersion: CONTRACT_VERSION,
    flagKey: input.flagKey,
    subjectKey: input.subjectKey,
    environment: input.environment,
    sdkVersion: input.sdkVersion,
    rolloutPercentage: input.rolloutPercentage,
    killSwitchEnabled: input.killSwitchEnabled,
    killSwitchApplied: assignment.killSwitchApplied,
    bucket: assignment.bucket,
    bucketSpaceSize: BUCKET_SPACE_SIZE,
    bucketDigest: assignment.bucketDigest,
    inRollout: assignment.inRollout,
    assignedVariant: assignment.assignedVariant,
    variants: input.variants,
    targetingRules: normalizedRules,
    evaluationLatencyMs: input.evaluationLatencyMs,
    evaluationSlaThresholdMs: LOCAL_EVALUATION_SLA_MS,
    evaluationSlaCompliant,
    evaluationManifestDigest,
    degradedFallback: degraded,
  };
}

function createR16FeatureFlagsPrismaRouteHandlers(deps: R16FeatureFlagsPrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      if (row.status === "ARCHIVED") return conflict;
      const prior = JSON.parse(row.payloadJson);
      const status = params.status ?? row.status;
      const disabled = status === "ARCHIVED" || status === "KILLED" || status === "PAUSED";
      if (disabled && params.payload.killSwitchEnabled === false) return conflict;
      if (
        status === "ROLLED_OUT" &&
        (params.payload.killSwitchEnabled === true ||
          (params.payload.rolloutPercentage !== undefined && params.payload.rolloutPercentage !== 100))
      )
        return conflict;
      const parsed = r16FeatureFlagCreateSchema.safeParse({
        ...prior,
        ...params.payload,
        ...(disabled ? { killSwitchEnabled: true } : {}),
        ...(status === "ROLLED_OUT" ? { killSwitchEnabled: false, rolloutPercentage: 100 } : {}),
      });
      if (!parsed.success) return conflict;
      if (prior.killSwitchEnabled && status === "ROLLED_OUT" && params.payload.killSwitchEnabled !== false)
        return conflict;
      const payload = buildFeatureFlagEvaluationPayload(
        parsed.data,
        params.tenantId,
        deps.signingSecret,
        prior.degradedFallback === true
      );
      return super.updateWithOptimisticLock({ ...params, payload });
    }
  }
  const repository = new LifecycleRepository(
    "R18-F25",
    deps.prisma.alcalenExperimentAssignmentF25,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<R16FeatureFlagCreateInput, R16FeatureFlagUpdateInput>({
    featureId: "R18-F25",
    eventType: "com.meridian.r18.r16_feature_flags_controlled_rollout_sdk.v1",
    routePath: "/api/v2/alcalen/feature-flags",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: r16FeatureFlagCreateSchema,
    updateSchema: r16FeatureFlagUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.prerequisiteNodes && input.prerequisiteEdges
        ? { nodes: input.prerequisiteNodes, edges: input.prerequisiteEdges }
        : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildFeatureFlagEvaluationPayload(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  BUCKET_SPACE_SIZE,
  buildFeatureFlagEvaluationPayload,
  CONTRACT_VERSION,
  computeStickyBucket,
  createR16FeatureFlagsPrismaRouteHandlers,
  evaluateStickyBucketAssignment,
  featureFlagStatusSchema,
  LOCAL_EVALUATION_SLA_MS,
  r16FeatureFlagCreateSchema,
  r16FeatureFlagUpdateSchema,
  selectVariantFromBucket,
  variantAllocationSchema,
};
export type {
  FeatureFlagStatus,
  R16FeatureFlagCreateInput,
  R16FeatureFlagsPrismaDeps,
  R16FeatureFlagUpdateInput,
  StickyBucketAssignment,
  VariantAllocation,
};
