import { createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch7PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const I18N_COMPLIANCE_FEATURE_ID = "R18-F33";
const I18N_COMPLIANCE_EVENT_TYPE = "com.meridian.r18.full_i18n_rtl_regional_compliance_pack.v1";
const I18N_COMPLIANCE_ROUTE_PATH = "/api/v2/alcalen/full-i18n-rtl-regional-compliance-pack";
const I18N_COMPLIANCE_CONTRACT_VERSION = "internal.core.v1";
const I18N_COMPLIANCE_SLA_TARGET_BUNDLE_KB = 15;
const BCP47_LOCALE_REGEX = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
const RTL_LANGUAGE_PREFIX_REGEX = /^(?:ar|he|fa|ur)(?:-|$)/i;
const FORBIDDEN_MESSAGE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const i18nComplianceCreateSchema = z.object({
  bundleId: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,127}$/)
    .default("default-bundle"),
  locale: z
    .string()
    .regex(BCP47_LOCALE_REGEX, "locale must be a valid BCP-47 tag")
    .refine((v) => {
      try {
        Intl.getCanonicalLocales(v);
        return true;
      } catch {
        return false;
      }
    }, "Unsupported locale syntax")
    .default("en-US"),
  complianceRegime: z.enum(["GDPR", "DPDP", "CCPA", "LGPD"]).default("GDPR"),
  icuMessages: z
    .record(
      z.string().trim().min(1).max(200),
      z
        .string()
        .max(12000)
        .refine((v) => v.trim().length > 0, "Missing translation")
    )
    .default({}),
  gzippedBundleKb: z.number().min(0),
  idempotencyKey: z.string().min(4).optional(),
  i18nNodes: z.array(z.string()).optional(),
  i18nEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const i18nComplianceUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "PUBLISHED", "ARCHIVED", "DEGRADED_FALLBACK"]).optional(),
  gzippedBundleKb: z.number().min(0).optional(),
});

type I18nComplianceCreateInput = z.infer<typeof i18nComplianceCreateSchema>;
type I18nComplianceUpdateInput = z.infer<typeof i18nComplianceUpdateSchema>;
type TextDirection = "rtl" | "ltr";
type ComplianceRegime = "GDPR" | "DPDP" | "CCPA" | "LGPD";

interface I18nCompliancePrismaDeps {
  prisma: Pick<AlcalenBatch7PrismaClient, "alcalenI18nOverrideBundleF33" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function resolveTextDirection(locale: string): TextDirection {
  return RTL_LANGUAGE_PREFIX_REGEX.test(locale.trim()) ? "rtl" : "ltr";
}

function canonicalizeMessages(icuMessages: Record<string, string>): Record<string, string> {
  const sortedKeys = Object.keys(icuMessages)
    .filter((key) => !FORBIDDEN_MESSAGE_KEYS.has(key))
    .sort((a, b) => a.localeCompare(b));
  const normalized: Record<string, string> = {};
  for (const key of sortedKeys) {
    normalized[key] = icuMessages[key];
  }
  return normalized;
}

function buildI18nCompliancePayload(
  input: I18nComplianceCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const textDirection = resolveTextDirection(input.locale);
  const canonicalMessages = canonicalizeMessages(input.icuMessages);
  const messageCount = Object.keys(canonicalMessages).length;
  const canonicalEnvelope = JSON.stringify({
    tenantId,
    contractVersion: I18N_COMPLIANCE_CONTRACT_VERSION,
    bundleId: input.bundleId,
    locale: input.locale,
    textDirection,
    complianceRegime: input.complianceRegime,
    icuMessages: canonicalMessages,
    gzippedBundleKb: input.gzippedBundleKb,
  });
  const bundleChecksum = createHmac("sha256", signingSecret).update(canonicalEnvelope).digest("hex");
  const slaCompliant = input.gzippedBundleKb < I18N_COMPLIANCE_SLA_TARGET_BUNDLE_KB;

  return {
    contractVersion: I18N_COMPLIANCE_CONTRACT_VERSION,
    bundleId: input.bundleId,
    locale: input.locale,
    textDirection,
    complianceRegime: input.complianceRegime,
    messageCount,
    icuMessages: canonicalMessages,
    gzippedBundleKb: input.gzippedBundleKb,
    bundleChecksum,
    slaTargetBundleKb: I18N_COMPLIANCE_SLA_TARGET_BUNDLE_KB,
    slaCompliant,
    degradedFallback: degraded,
  };
}

function createI18nCompliancePrismaRouteHandlers(deps: I18nCompliancePrismaDeps) {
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
      const data = i18nComplianceCreateSchema.safeParse({ ...prior, ...params.payload });
      if (!data.success) return conflict;
      const payload = buildI18nCompliancePayload(
        data.data,
        params.tenantId,
        deps.signingSecret,
        prior.degradedFallback === true
      );
      return super.updateWithOptimisticLock({ ...params, payload });
    }
  }
  const repository = new LifecycleRepository(
    I18N_COMPLIANCE_FEATURE_ID,
    deps.prisma.alcalenI18nOverrideBundleF33,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<I18nComplianceCreateInput, I18nComplianceUpdateInput>({
    featureId: I18N_COMPLIANCE_FEATURE_ID,
    eventType: I18N_COMPLIANCE_EVENT_TYPE,
    routePath: I18N_COMPLIANCE_ROUTE_PATH,
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: i18nComplianceCreateSchema,
    updateSchema: i18nComplianceUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.i18nNodes && input.i18nEdges ? { nodes: input.i18nNodes, edges: input.i18nEdges } : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildI18nCompliancePayload(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  BCP47_LOCALE_REGEX,
  buildI18nCompliancePayload,
  createI18nCompliancePrismaRouteHandlers,
  I18N_COMPLIANCE_CONTRACT_VERSION,
  I18N_COMPLIANCE_EVENT_TYPE,
  I18N_COMPLIANCE_FEATURE_ID,
  I18N_COMPLIANCE_ROUTE_PATH,
  I18N_COMPLIANCE_SLA_TARGET_BUNDLE_KB,
  i18nComplianceCreateSchema,
  i18nComplianceUpdateSchema,
  resolveTextDirection,
};
export type {
  ComplianceRegime,
  I18nComplianceCreateInput,
  I18nCompliancePrismaDeps,
  I18nComplianceUpdateInput,
  TextDirection,
};
