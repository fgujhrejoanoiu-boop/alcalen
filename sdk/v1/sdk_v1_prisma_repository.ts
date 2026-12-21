import { createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch4PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const GATEWAY_OVERHEAD_SLA_MS = 15;

const sdkLanguageSchema = z.enum(["typescript", "python", "go", "java"]);

const embed = z
  .object({
    origin: z
      .string()
      .max(2048)
      .url()
      .refine((raw) => {
        try {
          const origin = new URL(raw);
          return origin.protocol === "https:" && !origin.hostname.includes("*") && raw === origin.origin;
        } catch {
          return false;
        }
      }, "Use an exact HTTPS origin"),
    gzippedBytes: z.number().int().positive(),
    clsScore: z.number().min(0),
  })
  .strict();
const scopes = z
  .array(
    z
      .string()
      .regex(/^[a-z0-9_.-]+:[a-z0-9_.-]+$/)
      .max(128)
  )
  .min(1)
  .max(128);
const sdkV1CreateSchema = z.object({
  sdkLanguage: sdkLanguageSchema,
  embed: embed.optional(),
  apiVersion: z.literal("1.0.0").default("1.0.0"),
  protocol: z.enum(["openapi", "grpc", "dual"]).default("dual"),
  schemaSpecId: z.string().min(2),
  schemaRevision: z.string().min(2).default("v1.0.0-frozen"),
  breakingChangesCount: z.number().int().min(0).default(0),
  apiKeyScopes: scopes,
  gatewayOverheadMs: z.number().min(0).default(8),
  idempotencyKey: z.string().min(4).optional(),
  codegenNodes: z.array(z.string()).optional(),
  codegenEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const sdkV1UpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "FROZEN_COMPATIBLE", "BREAKING_REJECTED", "DEPRECATED", "REVOKED"]).optional(),
  breakingChangesCount: z.number().int().min(0).optional(),
  apiKeyScopes: scopes.optional(),
  gatewayOverheadMs: z.number().min(0).optional(),
});

type SdkLanguage = z.infer<typeof sdkLanguageSchema>;
type SdkV1CreateInput = z.infer<typeof sdkV1CreateSchema>;
type SdkV1UpdateInput = z.infer<typeof sdkV1UpdateSchema>;
type FrozenCompatibilityStatus = "FROZEN_COMPATIBLE" | "BREAKING_REJECTED";

interface SdkCodegenTarget {
  packageName: string;
  generator: string;
  runtime: string;
}

interface SdkV1PrismaDeps {
  prisma: Pick<AlcalenBatch4PrismaClient, "alcalenApiKeyGrantF16" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

const SDK_PACKAGE_TARGETS: Record<SdkLanguage, SdkCodegenTarget> = {
  typescript: {
    packageName: "@alcalen/sdk-v1",
    generator: "openapi-ts-buf-v1",
    runtime: "node20+esm",
  },
  python: {
    packageName: "alcalen-sdk-v1",
    generator: "openapi-pydantic-grpcio-v1",
    runtime: "python3.11+",
  },
  go: {
    packageName: "github.com/alcalen/sdk-go/v1",
    generator: "oapi-codegen-protoc-go-v1",
    runtime: "go1.22+",
  },
  java: {
    packageName: "com.alcalen.sdk.v1",
    generator: "openapi-java-grpc-v1",
    runtime: "jdk21+",
  },
};

function evaluateFrozenCompatibility(breakingChangesCount: number): FrozenCompatibilityStatus {
  return breakingChangesCount === 0 ? "FROZEN_COMPATIBLE" : "BREAKING_REJECTED";
}

function buildSdkCodegenManifest(
  input: SdkV1CreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const normalizedScopes = Array.from(new Set(input.apiKeyScopes)).sort();
  const compatibilityStatus = evaluateFrozenCompatibility(input.breakingChangesCount);
  const gatewaySlaCompliant = input.gatewayOverheadMs < GATEWAY_OVERHEAD_SLA_MS;
  const target = SDK_PACKAGE_TARGETS[input.sdkLanguage];
  const canonicalManifest = JSON.stringify({
    tenantId,
    embed: input.embed,
    contractVersion: "internal.core.v1",
    apiVersion: input.apiVersion,
    protocol: input.protocol,
    sdkLanguage: input.sdkLanguage,
    schemaSpecId: input.schemaSpecId,
    schemaRevision: input.schemaRevision,
    breakingChangesCount: input.breakingChangesCount,
    apiKeyScopes: normalizedScopes,
  });
  const schemaManifestDigest = createHmac("sha256", signingSecret).update(canonicalManifest).digest("hex");

  return {
    contractVersion: "internal.core.v1",
    apiVersion: input.apiVersion,
    protocol: input.protocol,
    sdkLanguage: input.sdkLanguage,
    target,
    schemaSpecId: input.schemaSpecId,
    schemaRevision: input.schemaRevision,
    breakingChangesCount: input.breakingChangesCount,
    compatibilityStatus,
    apiKeyScopes: normalizedScopes,
    gatewayOverheadMs: input.gatewayOverheadMs,
    gatewaySlaThresholdMs: GATEWAY_OVERHEAD_SLA_MS,
    gatewaySlaCompliant,
    schemaManifestDigest,
    digestVersion: 2,
    embed: input.embed,
    embedBudgetMet: input.embed ? input.embed.gzippedBytes < 25600 && input.embed.clsScore === 0 : undefined,
    degradedFallback: degraded,
  };
}

function createSdkV1PrismaRouteHandlers(deps: SdkV1PrismaDeps) {
  class ManifestRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion || row.status === "REVOKED") return conflict;
      if (params.status === "REVOKED")
        return super.updateWithOptimisticLock({
          ...params,
          payload: { schemaManifestDigest: null, apiKeyScopes: [], embed: null, embedBudgetMet: false },
        });
      const prior = JSON.parse(row.payloadJson);
      const merged = sdkV1CreateSchema.safeParse({ ...prior, ...params.payload });
      if (!merged.success || merged.data.apiKeyScopes.some((scope) => !prior.apiKeyScopes.includes(scope)))
        return conflict;
      const data = buildSdkCodegenManifest(
        merged.data,
        params.tenantId,
        deps.signingSecret,
        prior.degradedFallback === true
      );
      const state = params.status ?? row.status;
      if (
        (state === "FROZEN_COMPATIBLE" || state === "BREAKING_REJECTED") &&
        state !== data.compatibilityStatus
      )
        return conflict;
      return super.updateWithOptimisticLock({ ...params, payload: data });
    }
  }
  const repository = new ManifestRepository(
    "R18-F16",
    deps.prisma.alcalenApiKeyGrantF16,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<SdkV1CreateInput, SdkV1UpdateInput>({
    featureId: "R18-F16",
    eventType: "com.meridian.r18.frozen_v1_0_openapi_grpc_typed_client_sdks.v1",
    routePath: "/api/v2/alcalen/sdk-v1",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: sdkV1CreateSchema,
    updateSchema: sdkV1UpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.codegenNodes && input.codegenEdges
        ? { nodes: input.codegenNodes, edges: input.codegenEdges }
        : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildSdkCodegenManifest(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  buildSdkCodegenManifest,
  createSdkV1PrismaRouteHandlers,
  evaluateFrozenCompatibility,
  GATEWAY_OVERHEAD_SLA_MS,
  SDK_PACKAGE_TARGETS,
  sdkLanguageSchema,
  sdkV1CreateSchema,
  sdkV1UpdateSchema,
};
export type {
  FrozenCompatibilityStatus,
  SdkCodegenTarget,
  SdkLanguage,
  SdkV1CreateInput,
  SdkV1PrismaDeps,
  SdkV1UpdateInput,
};
