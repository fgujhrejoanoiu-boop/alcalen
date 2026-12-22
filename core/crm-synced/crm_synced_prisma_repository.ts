import { createHash } from "node:crypto";
import type { PrismaTransaction } from "@calcom/prisma";
import { z } from "zod";
import type { AlcalenBatch1PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  DagEdge,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  AlcalenDomainInvariantError,
  type AlcalenRouteRuntimeConfig,
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";
import { computeQualificationTier, type QualificationTier, qualifyBooking } from "./qualification";

const crmLeadCreateSchema = z.object({
  leadEmail: z.string().trim().email().max(254),
  bookingUid: z.string().trim().min(1).max(128).optional(),
  gdprConsentGranted: z.boolean().optional(),
  consentVersion: z.string().trim().min(1).max(64).optional(),
  spamScore: z.number().min(0).max(100).optional(),
  companyDomain: z.string().trim().min(2).max(253).toLowerCase(),
  crmProvider: z.enum(["salesforce", "hubspot", "pipedrive", "attio"]),
  annualContractValueUsd: z.number().min(0),
  idempotencyKey: z.string().min(4).optional(),
  routingNodes: z.array(z.string()).optional(),
  routingEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const crmLeadUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "DISQUALIFIED", "DEGRADED_FALLBACK"]).optional(),
  gdprConsentGranted: z.literal(false).optional(),
  qualificationTier: z.never().optional(),
});

type CrmLeadCreateInput = z.infer<typeof crmLeadCreateSchema>;
type CrmLeadUpdateInput = z.infer<typeof crmLeadUpdateSchema>;

interface CrmSyncedPrismaHandlerDeps {
  transaction?: PrismaTransaction;
  prisma: Pick<AlcalenBatch1PrismaClient, "alcalenCoreF02State" | "alcalenUsageLedger">;
  resolveAuth: AlcalenRouteRuntimeConfig<CrmLeadCreateInput, CrmLeadUpdateInput>["resolveAuth"];
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function computeLeadSha256Hash(
  tenantId: string,
  leadEmail: string,
  companyDomain: string,
  crmProvider: CrmLeadCreateInput["crmProvider"]
): string {
  const canonical = `${tenantId}:${leadEmail.trim().toLowerCase()}:${companyDomain.trim().toLowerCase()}:${crmProvider}`;
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

function extractRoutingDag(input: CrmLeadCreateInput): { nodes: string[]; edges: DagEdge[] } | null {
  if (input.routingNodes && input.routingEdges) {
    return {
      nodes: input.routingNodes,
      edges: input.routingEdges,
    };
  }
  return null;
}

class LeadRepository extends PrismaAlcalenStateRepository {
  override async createOrDeduplicate(
    params: Parameters<PrismaAlcalenStateRepository["createOrDeduplicate"]>[0]
  ) {
    const saved = await super.createOrDeduplicate(params);
    if (!saved.deduplicated) return saved;
    const decision = JSON.parse(saved.record.payloadJson);
    if (saved.record.status === "DISQUALIFIED" || decision.decision === "blocked")
      throw new AlcalenDomainInvariantError(
        403,
        "CONSENT_WITHDRAWN",
        "Lead routing permission has been withdrawn"
      );
    if (decision.decision !== "qualified") return saved;
    const current = await params.prepare?.();
    if (
      !current ||
      current.decision !== "qualified" ||
      current.ownerUserId !== decision.ownerUserId ||
      current.bookingUid !== decision.bookingUid ||
      current.consentVersion !== decision.consentVersion
    )
      throw new AlcalenDomainInvariantError(
        409,
        "CRM_ROUTING_CHANGED",
        "Owner or booking changed. Qualify the lead again."
      );
    return saved;
  }
  override async updateWithOptimisticLock(
    params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
  ) {
    const row = await this.findActiveById(params.tenantId, params.id);
    if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
    if (row.status === "DISQUALIFIED" || row.version !== params.expectedVersion)
      return { updated: false, reason: "VERSION_CONFLICT" } as const;
    if (params.payload.gdprConsentGranted === false || params.status === "DISQUALIFIED") {
      return super.updateWithOptimisticLock({
        ...params,
        status: "DISQUALIFIED",
        payload: {
          gdprConsentGranted: false,
          decision: "blocked",
          ownerUserId: null,
          consentVersion: null,
          verifiedAt: null,
          leadHash: null,
          companyDomain: null,
          annualContractValueUsd: null,
          qualifiedByActorId: null,
          qualificationTier: null,
          bookingUid: null,
          routingNodes: [],
          routingEdges: [],
        },
      });
    }
    return super.updateWithOptimisticLock(params);
  }
}

function createCrmSyncedPrismaRouteHandlers(deps: CrmSyncedPrismaHandlerDeps) {
  const repository = new LeadRepository(
    "R18-F02",
    deps.prisma.alcalenCoreF02State,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<CrmLeadCreateInput, CrmLeadUpdateInput>({
    featureId: "R18-F02",
    eventType: "com.meridian.r18.crm_synced_instant_lead_qualification.v1",
    routePath: "/api/v2/alcalen/crm-synced-instant-lead-qualification",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: crmLeadCreateSchema,
    updateSchema: crmLeadUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: extractRoutingDag,
    prepareCreate: (input, actor, payload) => qualifyBooking(deps.transaction, actor, input, payload),
    computeDomainPayload: (input, actor, degraded) => {
      const qualificationTier = computeQualificationTier(input.annualContractValueUsd);
      const leadHash = computeLeadSha256Hash(
        actor.tenantId,
        input.leadEmail,
        input.companyDomain,
        input.crmProvider
      );

      return {
        companyDomain: input.companyDomain,
        crmProvider: input.crmProvider,
        annualContractValueUsd: input.annualContractValueUsd,
        qualificationTier,
        leadHash,
        qualifiedByActorId: actor.actorId,
        degradedFallback: degraded,
        ...(input.routingNodes ? { routingNodes: input.routingNodes } : {}),
        ...(input.routingEdges ? { routingEdges: input.routingEdges } : {}),
      };
    },
  });
}

export {
  computeLeadSha256Hash,
  computeQualificationTier,
  createCrmSyncedPrismaRouteHandlers,
  crmLeadCreateSchema,
  crmLeadUpdateSchema,
};
export type { CrmLeadCreateInput, CrmLeadUpdateInput, CrmSyncedPrismaHandlerDeps, QualificationTier };
