import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch13PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const ENRICHMENT_SOURCE_VALUES = [
  "crm",
  "linkedin_public",
  "prior_notes",
  "support_tickets",
  "billing",
] as const;

const CONTRACT_VERSION = "internal.core.v1";
const SLA_MAX_LATENCY_MS = 2000;

const preMeetingAiDossierCreateSchema = z.object({
  bookingId: z.string().min(2).max(128),
  hostUserId: z.string().min(2).max(128),
  accountDomain: z
    .string()
    .trim()
    .toLowerCase()
    .max(253)
    .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/),
  r26BriefTemplateId: z.string().min(2).max(128).default("r26_exec_brief_v1"),
  enrichmentSources: z.array(z.enum(ENRICHMENT_SOURCE_VALUES)).min(1).max(20),
  leadTimeMinutes: z.number().int().min(5).max(1440).default(30),
  dlpRedactionEnabled: z.literal(true).default(true),
  generationLatencyMs: z.number().min(0).default(420),
  idempotencyKey: z.string().min(4).optional(),
  pipelineNodes: z.array(z.string()).optional(),
  pipelineEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const preMeetingAiDossierUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "STALE", "DEGRADED_FALLBACK"]).optional(),
  generationLatencyMs: z.number().min(0).optional(),
});

type EnrichmentSource = (typeof ENRICHMENT_SOURCE_VALUES)[number];
type PreMeetingAiDossierCreateInput = z.infer<typeof preMeetingAiDossierCreateSchema>;
type PreMeetingAiDossierUpdateInput = z.infer<typeof preMeetingAiDossierUpdateSchema>;

interface PreMeetingAiDossierPrismaDeps {
  prisma: Pick<AlcalenBatch13PrismaClient, "alcalenPreMeetingAiDossierF64" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface CompiledPreMeetingDossier {
  contractVersion: string;
  dossierDigest: string;
  r26BriefSignature: string;
  talkingPointCount: number;
  slaCompliant: boolean;
  dlpRedactionApplied: boolean;
  redactedSourceCount: number;
  degradedFallback: boolean;
  briefMode: "R26_FULL" | "R26_DEGRADED_TEMPLATE";
}

function compilePreMeetingDossier(input: {
  tenantId: string;
  bookingId: string;
  hostUserId: string;
  accountDomain: string;
  r26BriefTemplateId: string;
  enrichmentSources: readonly EnrichmentSource[];
  leadTimeMinutes: number;
  dlpRedactionEnabled: boolean;
  generationLatencyMs: number;
  signingSecret: string;
  degraded?: boolean;
}): CompiledPreMeetingDossier {
  const uniqueSources = Array.from(new Set(input.enrichmentSources)).sort();
  const normalizedDomain = input.accountDomain.trim().toLowerCase();
  const degradedFallback = Boolean(input.degraded);
  const sensitiveSources = uniqueSources.filter(
    (source) => source === "billing" || source === "support_tickets"
  );
  const redactedSourceCount = input.dlpRedactionEnabled ? sensitiveSources.length : 0;

  let talkingPointCount = 2 + uniqueSources.length;
  if (degradedFallback) {
    talkingPointCount = 2;
  }

  const canonical = [
    CONTRACT_VERSION,
    input.tenantId,
    input.bookingId,
    input.hostUserId,
    normalizedDomain,
    input.r26BriefTemplateId,
    uniqueSources.join(","),
    String(input.leadTimeMinutes),
    String(input.dlpRedactionEnabled),
    String(degradedFallback),
  ].join("|");

  const dossierDigest = createHash("sha256").update(canonical).digest("hex");
  const r26BriefSignature = createHmac("sha256", input.signingSecret)
    .update(`${dossierDigest}|${input.r26BriefTemplateId}|${talkingPointCount}`)
    .digest("hex");

  const slaCompliant = input.generationLatencyMs <= SLA_MAX_LATENCY_MS;
  const briefMode = degradedFallback ? "R26_DEGRADED_TEMPLATE" : "R26_FULL";

  return {
    contractVersion: CONTRACT_VERSION,
    dossierDigest,
    r26BriefSignature,
    talkingPointCount,
    slaCompliant,
    dlpRedactionApplied: input.dlpRedactionEnabled,
    redactedSourceCount,
    degradedFallback,
    briefMode,
  };
}

function createPreMeetingAiDossierPrismaRouteHandlers(deps: PreMeetingAiDossierPrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      if (row.status === "STALE") return conflict;
      const measurement = params.payload.generationLatencyMs;
      if (params.status === "STALE")
        return super.updateWithOptimisticLock({
          ...params,
          payload: {
            hostUserId: null,
            accountDomain: null,
            enrichmentSources: [],
            r26BriefSignature: null,
            dossierDigest: null,
            talkingPointCount: 0,
          },
        });
      if (typeof measurement === "number")
        return super.updateWithOptimisticLock({
          ...params,
          payload: { ...params.payload, slaCompliant: measurement <= 2000 },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new LifecycleRepository(
    "R18-F64",
    deps.prisma.alcalenPreMeetingAiDossierF64,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<PreMeetingAiDossierCreateInput, PreMeetingAiDossierUpdateInput>({
    featureId: "R18-F64",
    eventType: "com.meridian.r18.pre_meeting_ai_dossier_r26_brief.v1",
    routePath: "/api/v2/alcalen/pre-meeting-ai-dossier-r26-brief",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: preMeetingAiDossierCreateSchema,
    updateSchema: preMeetingAiDossierUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.pipelineNodes && input.pipelineEdges
        ? { nodes: input.pipelineNodes, edges: input.pipelineEdges }
        : null,
    computeDomainPayload: (input, actor, degraded) => {
      const compiled = compilePreMeetingDossier({
        tenantId: actor.tenantId,
        bookingId: input.bookingId,
        hostUserId: input.hostUserId,
        accountDomain: input.accountDomain,
        r26BriefTemplateId: input.r26BriefTemplateId,
        enrichmentSources: input.enrichmentSources,
        leadTimeMinutes: input.leadTimeMinutes,
        dlpRedactionEnabled: input.dlpRedactionEnabled,
        generationLatencyMs: input.generationLatencyMs,
        signingSecret: deps.signingSecret,
        degraded,
      });

      return {
        contractVersion: compiled.contractVersion,
        bookingId: input.bookingId,
        hostUserId: input.hostUserId,
        accountDomain: input.accountDomain.trim().toLowerCase(),
        r26BriefTemplateId: input.r26BriefTemplateId,
        enrichmentSources: Array.from(new Set(input.enrichmentSources)).sort(),
        leadTimeMinutes: input.leadTimeMinutes,
        dlpRedactionEnabled: input.dlpRedactionEnabled,
        generationLatencyMs: input.generationLatencyMs,
        dossierDigest: compiled.dossierDigest,
        r26BriefSignature: compiled.r26BriefSignature,
        talkingPointCount: compiled.talkingPointCount,
        slaCompliant: compiled.slaCompliant,
        dlpRedactionApplied: compiled.dlpRedactionApplied,
        redactedSourceCount: compiled.redactedSourceCount,
        degradedFallback: compiled.degradedFallback,
        briefMode: compiled.briefMode,
      };
    },
  });
}

export {
  compilePreMeetingDossier,
  createPreMeetingAiDossierPrismaRouteHandlers,
  preMeetingAiDossierCreateSchema,
  preMeetingAiDossierUpdateSchema,
};
export type {
  CompiledPreMeetingDossier,
  EnrichmentSource,
  PreMeetingAiDossierCreateInput,
  PreMeetingAiDossierPrismaDeps,
  PreMeetingAiDossierUpdateInput,
};
