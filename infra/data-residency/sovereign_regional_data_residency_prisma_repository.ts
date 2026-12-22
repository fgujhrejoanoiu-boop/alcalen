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

const regionalDataResidencyCreateSchema = z
  .object({
    jurisdiction: z.enum(["EU_FRANKFURT", "US_EAST", "IN_MUMBAI", "AP_SINGAPORE", "CH_ZURICH"]),
    primaryDbClusterId: z.string().min(3).max(128),
    kmsKeyArn: z.string().min(8).max(256),
    crossBorderReplicationBlocked: z.literal(true).default(true),
    piiTokenizationEnabled: z.literal(true).default(true),
    retentionDays: z.number().int().min(30).max(3650).default(365),
    complianceFrameworks: z.array(z.enum(["GDPR", "DPDP_IN", "HIPAA", "SOC2", "ISO27001", "FINMA"])).min(1),
    idempotencyKey: z.string().min(4).optional(),
    residencyNodes: z.array(z.string()).optional(),
    residencyEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  })
  .refine((v) => {
    const region = {
      EU_FRANKFURT: "eu-central-1",
      US_EAST: "us-east-1",
      IN_MUMBAI: "ap-south-1",
      AP_SINGAPORE: "ap-southeast-1",
      CH_ZURICH: "eu-central-2",
    }[v.jurisdiction];
    const arn = /^arn:aws:kms:([a-z0-9-]+):\d{12}:key\/[A-Za-z0-9_-]+$/.exec(v.kmsKeyArn);
    return arn?.[1] === region;
  }, "KMS region and jurisdiction must match");
const regionalDataResidencyUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "DEGRADED_FALLBACK"]).optional(),
  crossBorderReplicationBlocked: z.literal(true).optional(),
});

type RegionalDataResidencyCreateInput = z.infer<typeof regionalDataResidencyCreateSchema>;
type RegionalDataResidencyUpdateInput = z.infer<typeof regionalDataResidencyUpdateSchema>;

interface RegionalDataResidencyPrismaDeps {
  prisma: Pick<AlcalenBatch15PrismaClient, "alcalenRegionalDataResidencyF71" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface DataResidencyEvaluation {
  sovereigntyCompliant: boolean;
  kmsKeyHash: string;
  residencyPolicyDigest: string;
  residencyAttestationSignature: string;
}

function evaluateRegionalDataResidency(
  tenantId: string,
  input: RegionalDataResidencyCreateInput,
  signingSecret: string
): DataResidencyEvaluation {
  const sovereigntyCompliant = input.crossBorderReplicationBlocked && input.piiTokenizationEnabled;
  const kmsKeyHash = createHash("sha256").update(input.kmsKeyArn).digest("hex");
  const canonical = `${tenantId}|${input.jurisdiction}|${input.primaryDbClusterId}|${kmsKeyHash}|${input.retentionDays}|${input.complianceFrameworks.join(",")}`;
  const residencyPolicyDigest = createHash("sha256").update(canonical).digest("hex");
  const residencyAttestationSignature = createHmac("sha256", signingSecret)
    .update(residencyPolicyDigest)
    .digest("hex");

  return {
    sovereigntyCompliant,
    kmsKeyHash,
    residencyPolicyDigest,
    residencyAttestationSignature,
  };
}

function buildRegionalDataResidencyPayload(
  input: RegionalDataResidencyCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const evaluation = evaluateRegionalDataResidency(tenantId, input, signingSecret);
  return {
    contractVersion: "internal.core.v1",
    featureId: "R18-F71",
    jurisdiction: input.jurisdiction,
    primaryDbClusterId: input.primaryDbClusterId,
    kmsKeyHash: evaluation.kmsKeyHash,
    crossBorderReplicationBlocked: input.crossBorderReplicationBlocked,
    piiTokenizationEnabled: input.piiTokenizationEnabled,
    retentionDays: input.retentionDays,
    complianceFrameworks: input.complianceFrameworks,
    policyRequirementsMet: evaluation.sovereigntyCompliant,
    sovereigntyCompliant: false,
    placementVerified: false,
    residencyPolicyDigest: evaluation.residencyPolicyDigest,
    residencyAttestationSignature: evaluation.residencyAttestationSignature,
    degradedFallback: degraded,
  };
}

function createRegionalDataResidencyPrismaRouteHandlers(deps: RegionalDataResidencyPrismaDeps) {
  const repository = new PrismaAlcalenStateRepository(
    "R18-F71",
    deps.prisma.alcalenRegionalDataResidencyF71,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers({
    featureId: "R18-F71",
    eventType: "com.meridian.r18.sovereign_regional_data_residency.v1",
    routePath: "/api/v2/alcalen/sovereign-regional-data-residency",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: regionalDataResidencyCreateSchema,
    updateSchema: regionalDataResidencyUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.residencyNodes && input.residencyEdges
        ? { nodes: input.residencyNodes, edges: input.residencyEdges }
        : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildRegionalDataResidencyPayload(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  createRegionalDataResidencyPrismaRouteHandlers,
  evaluateRegionalDataResidency,
  regionalDataResidencyCreateSchema,
  regionalDataResidencyUpdateSchema,
};
export type {
  DataResidencyEvaluation,
  RegionalDataResidencyCreateInput,
  RegionalDataResidencyPrismaDeps,
  RegionalDataResidencyUpdateInput,
};
