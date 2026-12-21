import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch9PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  isHttpsSafeUrl,
  type TenantCircuitBreaker,
  type TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const FEATURE_ID = "R18-F45";
const EVENT_TYPE = "com.meridian.r18.white_label_scheduling_atoms_sdk_v2.v1";
const ROUTE_PATH = "/api/v2/alcalen/white-label-scheduling-atoms-sdk-v2";
const CONTRACT_VERSION = "internal.core.v1";
const MAX_GZIPPED_BYTES = 25600;
const TARGET_CLS_SCORE = 0;

const atomRenderModeSchema = z.enum(["react_headless", "web_component_shadow_dom"]);
const atomStatusSchema = z.enum(["ACTIVE", "PUBLISHED", "DEPRECATED", "DEGRADED_FALLBACK"]);

const atomsSdkV2CreateSchema = z.object({
  atomId: z.string().min(2),
  renderMode: atomRenderModeSchema,
  allowedOrigin: z
    .string()
    .url()
    .refine((value) => isHttpsSafeUrl(value) && new URL(value).origin === value && !value.includes("*"), {
      message: "allowedOrigin must use https://",
    }),
  themeTokens: z
    .record(
      z.string().regex(/^--[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/),
      z
        .string()
        .trim()
        .regex(/^[a-zA-Z0-9 #%.,_-]{1,128}$/)
    )
    .refine((t) => Object.keys(t).length <= 128, "Too many theme tokens"),
  gzippedBytes: z.number().int().min(1).default(18400),
  clsScore: z.number().min(0).default(0),
  idempotencyKey: z.string().min(4).optional(),
  atomNodes: z.array(z.string()).optional(),
  atomEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const atomsSdkV2UpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "DEPRECATED", "DEGRADED_FALLBACK"]).optional(),
  gzippedBytes: z.number().int().min(1).optional(),
});

type AtomRenderMode = z.infer<typeof atomRenderModeSchema>;
type AtomStatus = z.infer<typeof atomStatusSchema>;
type AtomsSdkV2CreateInput = z.infer<typeof atomsSdkV2CreateSchema>;
type AtomsSdkV2UpdateInput = z.infer<typeof atomsSdkV2UpdateSchema>;

interface AtomBundleBudgetInput {
  tenantId: string;
  atomId: string;
  renderMode: AtomRenderMode;
  allowedOrigin: string;
  themeTokens: Record<string, string>;
  gzippedBytes: number;
  clsScore: number;
  signingSecret: string;
}

interface AtomBundleBudgetEvaluation {
  atomId: string;
  renderMode: AtomRenderMode;
  allowedOrigin: string;
  themeTokenCount: number;
  gzippedBytes: number;
  maxGzippedBytes: number;
  clsScore: number;
  targetClsScore: number;
  shadowDomIsolated: boolean;
  atomBundleDigest: string;
  scopedWidgetJwtAttestation: string;
  slaCompliant: boolean;
}

interface AtomsSdkV2PrismaDeps {
  prisma: Pick<AlcalenBatch9PrismaClient, "alcalenSchedulingAtomConfigF45" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function hmacSha256Hex(secret: string, value: string): string {
  return createHmac("sha256", secret).update(value, "utf8").digest("hex");
}

function evaluateAtomBundleBudget(params: AtomBundleBudgetInput): AtomBundleBudgetEvaluation {
  const normalizedAtomId = params.atomId.trim();
  const normalizedOrigin = params.allowedOrigin.trim().toLowerCase();
  const sortedTokenEntries = Object.entries(params.themeTokens).sort(([a], [b]) => a.localeCompare(b));
  const canonicalTokens = sortedTokenEntries.map(([k, v]) => `${k}=${v}`).join(";");
  const canonical = [
    `feature:${FEATURE_ID}`,
    `contract:${CONTRACT_VERSION}`,
    `tenant:${params.tenantId}`,
    `atom:${normalizedAtomId}`,
    `mode:${params.renderMode}`,
    `origin:${normalizedOrigin}`,
    `tokens:${canonicalTokens}`,
    `gzippedBytes:${params.gzippedBytes}`,
    `clsScore:${params.clsScore}`,
  ].join("\n");

  const atomBundleDigest = sha256Hex(canonical);
  const scopedWidgetJwtAttestation = hmacSha256Hex(
    params.signingSecret,
    `${params.tenantId}:${normalizedOrigin}:${atomBundleDigest}`
  );
  const slaCompliant = params.gzippedBytes < MAX_GZIPPED_BYTES && params.clsScore === TARGET_CLS_SCORE;

  return {
    atomId: normalizedAtomId,
    renderMode: params.renderMode,
    allowedOrigin: normalizedOrigin,
    themeTokenCount: sortedTokenEntries.length,
    gzippedBytes: params.gzippedBytes,
    maxGzippedBytes: MAX_GZIPPED_BYTES,
    clsScore: params.clsScore,
    targetClsScore: TARGET_CLS_SCORE,
    shadowDomIsolated: params.renderMode === "web_component_shadow_dom",
    atomBundleDigest,
    scopedWidgetJwtAttestation,
    slaCompliant,
  };
}

function buildAtomsSdkV2Payload(
  input: AtomsSdkV2CreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const budget = evaluateAtomBundleBudget({
    tenantId,
    atomId: input.atomId,
    renderMode: input.renderMode,
    allowedOrigin: input.allowedOrigin,
    themeTokens: input.themeTokens,
    gzippedBytes: input.gzippedBytes,
    clsScore: input.clsScore,
    signingSecret,
  });

  return {
    featureId: FEATURE_ID,
    contractVersion: CONTRACT_VERSION,
    atomId: budget.atomId,
    renderMode: budget.renderMode,
    allowedOrigin: budget.allowedOrigin,
    themeTokens: input.themeTokens,
    themeTokenCount: budget.themeTokenCount,
    gzippedBytes: budget.gzippedBytes,
    maxGzippedBytes: budget.maxGzippedBytes,
    clsScore: budget.clsScore,
    targetClsScore: budget.targetClsScore,
    shadowDomIsolated: budget.shadowDomIsolated,
    atomBundleDigest: budget.atomBundleDigest,
    scopedWidgetJwtAttestation: budget.scopedWidgetJwtAttestation,
    slaCompliant: budget.slaCompliant,
    degradedFallback: degraded,
  };
}

function createAtomsSdkV2PrismaRouteHandlers(deps: AtomsSdkV2PrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      if (row.status === "DEPRECATED") return conflict;
      if (params.status === "DEPRECATED")
        return super.updateWithOptimisticLock({
          ...params,
          payload: { allowedOrigin: null, scopedWidgetJwtAttestation: null, atomBundleDigest: null },
        });
      const prior = JSON.parse(row.payloadJson);
      const input = atomsSdkV2CreateSchema.safeParse({ ...prior, ...params.payload });
      if (!input.success) return conflict;
      const payload = buildAtomsSdkV2Payload(
        input.data,
        params.tenantId,
        deps.signingSecret,
        prior.degradedFallback === true
      );
      return super.updateWithOptimisticLock({ ...params, payload });
    }
  }
  const repository = new LifecycleRepository(
    FEATURE_ID,
    deps.prisma.alcalenSchedulingAtomConfigF45,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<AtomsSdkV2CreateInput, AtomsSdkV2UpdateInput>({
    featureId: FEATURE_ID,
    eventType: EVENT_TYPE,
    routePath: ROUTE_PATH,
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: atomsSdkV2CreateSchema,
    updateSchema: atomsSdkV2UpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.atomNodes && input.atomEdges ? { nodes: input.atomNodes, edges: input.atomEdges } : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildAtomsSdkV2Payload(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  atomRenderModeSchema,
  atomsSdkV2CreateSchema,
  atomsSdkV2UpdateSchema,
  atomStatusSchema,
  buildAtomsSdkV2Payload,
  CONTRACT_VERSION,
  createAtomsSdkV2PrismaRouteHandlers,
  EVENT_TYPE,
  evaluateAtomBundleBudget,
  FEATURE_ID,
  MAX_GZIPPED_BYTES,
  ROUTE_PATH,
  TARGET_CLS_SCORE,
};
export type {
  AtomBundleBudgetEvaluation,
  AtomBundleBudgetInput,
  AtomRenderMode,
  AtomsSdkV2CreateInput,
  AtomsSdkV2PrismaDeps,
  AtomsSdkV2UpdateInput,
  AtomStatus,
};
