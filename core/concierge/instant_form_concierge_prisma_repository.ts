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

const FEATURE_ID = "R18-F41";
const EVENT_TYPE = "com.meridian.r18.instant_form_to_meet_concierge.v1";
const ROUTE_PATH = "/api/v2/alcalen/instant-form-to-meet-concierge";
const CONTRACT_VERSION = "internal.core.v1";
const SLA_TARGET_MS = 250;
const SPAM_SCORE_THRESHOLD = 50;

const crmLookupSourceSchema = z.enum(["r26_live", "cached_owner_map"]);
const instantFormConciergeStatusSchema = z.enum(["ACTIVE", "BOOKED", "SPAM_BLOCKED", "DEGRADED_FALLBACK"]);

const instantFormConciergeCreateSchema = z.object({
  leadEmailDomain: z
    .string()
    .trim()
    .toLowerCase()
    .max(253)
    .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/),
  formId: z.string().min(1),
  gdprConsentGranted: z.boolean(),
  spamScore: z.number().min(0).max(100).default(5),
  crmLookupSource: crmLookupSourceSchema,
  assignedOwnerId: z.string().trim().min(1).max(128),
  routeToSlotMs: z.number().min(0).default(145),
  idempotencyKey: z.string().min(4).optional(),
  ruleNodes: z.array(z.string()).optional(),
  ruleEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const instantFormConciergeUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "SPAM_BLOCKED", "DEGRADED_FALLBACK"]).optional(),
  gdprConsentGranted: z.literal(false).optional(),
  routeToSlotMs: z.number().min(0).optional(),
});

type CrmLookupSource = z.infer<typeof crmLookupSourceSchema>;
type InstantFormConciergeStatus = z.infer<typeof instantFormConciergeStatusSchema>;
type InstantFormConciergeCreateInput = z.infer<typeof instantFormConciergeCreateSchema>;
type InstantFormConciergeUpdateInput = z.infer<typeof instantFormConciergeUpdateSchema>;

interface LeadConciergeRouteInput {
  tenantId: string;
  leadEmailDomain: string;
  formId: string;
  gdprConsentGranted: boolean;
  spamScore: number;
  crmLookupSource: CrmLookupSource;
  assignedOwnerId: string;
  routeToSlotMs: number;
}

interface LeadConciergeRouteEvaluation {
  leadEmailDomain: string;
  formId: string;
  gdprConsentGranted: boolean;
  spamScore: number;
  crmLookupSource: CrmLookupSource;
  assignedOwnerId: string;
  routeToSlotMs: number;
  conciergeRoutingDigest: string;
  routingOutcome: "BOOKABLE" | "GDPR_BLOCKED" | "SPAM_BLOCKED" | "SLA_BREACHED";
  slaTargetMs: number;
  slaCompliant: boolean;
}

interface InstantFormConciergePrismaDeps {
  prisma: Pick<AlcalenBatch9PrismaClient, "alcalenInstantFormConciergeF41" | "alcalenUsageLedger">;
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

function resolveRoutingOutcome(
  gdprConsentGranted: boolean,
  spamScore: number,
  routeToSlotMs: number
): LeadConciergeRouteEvaluation["routingOutcome"] {
  if (!gdprConsentGranted) {
    return "GDPR_BLOCKED";
  }
  if (spamScore >= SPAM_SCORE_THRESHOLD) {
    return "SPAM_BLOCKED";
  }
  if (routeToSlotMs >= SLA_TARGET_MS) {
    return "SLA_BREACHED";
  }
  return "BOOKABLE";
}

function evaluateLeadConciergeRoute(params: LeadConciergeRouteInput): LeadConciergeRouteEvaluation {
  const normalizedDomain = params.leadEmailDomain.trim().toLowerCase();
  const normalizedFormId = params.formId.trim();
  const normalizedOwnerId = params.assignedOwnerId.trim();
  const canonical = [
    `feature:${FEATURE_ID}`,
    `contract:${CONTRACT_VERSION}`,
    `tenant:${params.tenantId}`,
    `domain:${normalizedDomain}`,
    `form:${normalizedFormId}`,
    `gdpr:${String(params.gdprConsentGranted)}`,
    `spam:${params.spamScore}`,
    `crm:${params.crmLookupSource}`,
    `owner:${normalizedOwnerId}`,
    `latency:${params.routeToSlotMs}`,
  ].join("\n");
  const conciergeRoutingDigest = sha256Hex(canonical);
  const slaCompliant =
    params.routeToSlotMs < SLA_TARGET_MS &&
    params.gdprConsentGranted &&
    params.spamScore < SPAM_SCORE_THRESHOLD;
  const routingOutcome = resolveRoutingOutcome(
    params.gdprConsentGranted,
    params.spamScore,
    params.routeToSlotMs
  );

  return {
    leadEmailDomain: normalizedDomain,
    formId: normalizedFormId,
    gdprConsentGranted: params.gdprConsentGranted,
    spamScore: params.spamScore,
    crmLookupSource: params.crmLookupSource,
    assignedOwnerId: normalizedOwnerId,
    routeToSlotMs: params.routeToSlotMs,
    conciergeRoutingDigest,
    routingOutcome,
    slaTargetMs: SLA_TARGET_MS,
    slaCompliant,
  };
}

function buildInstantFormConciergePayload(
  input: InstantFormConciergeCreateInput,
  tenantId: string,
  degraded: boolean
): Record<string, unknown> {
  const evaluation = evaluateLeadConciergeRoute({
    tenantId,
    leadEmailDomain: input.leadEmailDomain,
    formId: input.formId,
    gdprConsentGranted: input.gdprConsentGranted,
    spamScore: input.spamScore,
    crmLookupSource: input.crmLookupSource,
    assignedOwnerId: input.assignedOwnerId,
    routeToSlotMs: input.routeToSlotMs,
  });

  const disclose = !degraded && evaluation.gdprConsentGranted && evaluation.spamScore < SPAM_SCORE_THRESHOLD;
  return {
    featureId: FEATURE_ID,
    contractVersion: CONTRACT_VERSION,
    leadEmailDomain: disclose ? evaluation.leadEmailDomain : null,
    formId: evaluation.formId,
    gdprConsentGranted: evaluation.gdprConsentGranted,
    spamScore: evaluation.spamScore,
    crmLookupSource: evaluation.crmLookupSource,
    assignedOwnerId: disclose ? evaluation.assignedOwnerId : null,
    routeToSlotMs: evaluation.routeToSlotMs,
    conciergeRoutingDigest: disclose ? evaluation.conciergeRoutingDigest : null,
    routingOutcome: evaluation.routingOutcome,
    slaTargetMs: evaluation.slaTargetMs,
    slaCompliant: evaluation.slaCompliant,
    degradedFallback: degraded,
  };
}

function createInstantFormConciergePrismaRouteHandlers(deps: InstantFormConciergePrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      const prior = JSON.parse(row.payloadJson);
      if (prior.gdprConsentGranted === false || row.status === "SPAM_BLOCKED") return conflict;
      const withdrawn = params.payload.gdprConsentGranted === false;
      if (withdrawn || params.status === "SPAM_BLOCKED")
        return super.updateWithOptimisticLock({
          ...params,
          payload: {
            gdprConsentGranted: false,
            leadEmailDomain: null,
            assignedOwnerId: null,
            conciergeRoutingDigest: null,
            routingOutcome: withdrawn ? "GDPR_BLOCKED" : "SPAM_BLOCKED",
            slaCompliant: false,
          },
        });
      if (!Object.keys(params.payload).length) return super.updateWithOptimisticLock(params);
      const input = instantFormConciergeCreateSchema.safeParse({ ...prior, ...params.payload });
      if (!input.success) return conflict;
      const payload = buildInstantFormConciergePayload(
        input.data,
        params.tenantId,
        prior.degradedFallback === true
      );
      return super.updateWithOptimisticLock({ ...params, payload });
    }
  }
  const repository = new LifecycleRepository(
    FEATURE_ID,
    deps.prisma.alcalenInstantFormConciergeF41,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<InstantFormConciergeCreateInput, InstantFormConciergeUpdateInput>({
    featureId: FEATURE_ID,
    eventType: EVENT_TYPE,
    routePath: ROUTE_PATH,
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: instantFormConciergeCreateSchema,
    updateSchema: instantFormConciergeUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.ruleNodes && input.ruleEdges ? { nodes: input.ruleNodes, edges: input.ruleEdges } : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildInstantFormConciergePayload(input, actor.tenantId, degraded),
  });
}

export {
  buildInstantFormConciergePayload,
  CONTRACT_VERSION,
  createInstantFormConciergePrismaRouteHandlers,
  crmLookupSourceSchema,
  evaluateLeadConciergeRoute,
  EVENT_TYPE,
  FEATURE_ID,
  instantFormConciergeCreateSchema,
  instantFormConciergeStatusSchema,
  instantFormConciergeUpdateSchema,
  ROUTE_PATH,
  SLA_TARGET_MS,
  SPAM_SCORE_THRESHOLD,
};
export type {
  CrmLookupSource,
  InstantFormConciergeCreateInput,
  InstantFormConciergePrismaDeps,
  InstantFormConciergeStatus,
  InstantFormConciergeUpdateInput,
  LeadConciergeRouteEvaluation,
  LeadConciergeRouteInput,
};
