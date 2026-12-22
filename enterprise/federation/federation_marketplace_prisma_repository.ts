import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import type { AlcalenBatch8PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  AlcalenDomainInvariantError,
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const FEDERATION_MARKETPLACE_FEATURE_ID = "R18-F37";
const FEDERATION_MARKETPLACE_EVENT_TYPE = "com.meridian.r18.cross_org_federated_sharing_data_marketplace.v1";
const FEDERATION_MARKETPLACE_ROUTE_PATH = "/api/v2/alcalen/cross-org-federated-sharing-data-marketplace";
const FEDERATION_MARKETPLACE_CONTRACT_VERSION = "internal.core.v1";
const FEDERATION_MARKETPLACE_SLA_TARGET_NEGOTIATION_MS = 50;

const federationMarketplaceCreateSchema = z.object({
  partnerOrgId: z.string().trim().min(2).max(160),
  offeredCapabilities: z.array(z.string().min(1)).default([]),
  requestedCapabilities: z.array(z.string().min(1)).default([]),
  negotiationLatencyMs: z.number().min(0).default(19),
  idempotencyKey: z.string().min(4).optional(),
  fedNodes: z.array(z.string()).optional(),
  fedEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const federationMarketplaceUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "NEGOTIATED", "REVOKED", "DEGRADED_FALLBACK"]).optional(),
  negotiationLatencyMs: z.number().min(0).optional(),
});

type FederationMarketplaceCreateInput = z.infer<typeof federationMarketplaceCreateSchema>;
type FederationMarketplaceUpdateInput = z.infer<typeof federationMarketplaceUpdateSchema>;
type FederationLinkStatus = "ACTIVE" | "NEGOTIATED" | "REVOKED" | "DEGRADED_FALLBACK";

interface FederationMarketplacePrismaDeps {
  prisma: Pick<AlcalenBatch8PrismaClient, "alcalenEcosystemFederationLinkF37" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function normalizeCapabilities(capabilities: readonly string[]): string[] {
  const unique = new Set<string>();
  for (const raw of capabilities) {
    const trimmed = raw.trim();
    if (trimmed.length > 0) {
      unique.add(trimmed);
    }
  }
  return Array.from(unique).sort((a, b) => a.localeCompare(b));
}

function intersectCapabilities(offered: readonly string[], requested: readonly string[]): string[] {
  const offeredSet = new Set(normalizeCapabilities(offered));
  const matched = new Set<string>();
  for (const raw of requested) {
    const trimmed = raw.trim();
    if (trimmed.length > 0 && offeredSet.has(trimmed)) {
      matched.add(trimmed);
    }
  }
  return Array.from(matched).sort((a, b) => a.localeCompare(b));
}

const partnerGrant = z
  .object({
    tenantId: z.string().min(1),
    partnerOrgId: z.string().min(1),
    capabilities: z.array(z.string().regex(/^[a-z0-9_:-]+(?:\.[a-z0-9_:-]+)*$/)),
    actorIds: z.array(z.string().min(1).max(160)).min(1).optional(),
    expiresAt: z.string().datetime(),
  })
  .strict();
function partnerCapabilities(
  tenantId: string,
  partnerOrgId: string,
  raw = runtimeEnv.ALCALEN_PARTNER_GRANTS,
  actorId?: string
): string[] {
  if (!raw || tenantId === partnerOrgId) return [];
  try {
    const matches = z
      .array(partnerGrant)
      .parse(JSON.parse(raw))
      .filter((v) => v.tenantId === tenantId && v.partnerOrgId === partnerOrgId);
    if (matches.length !== 1 || Date.parse(matches[0].expiresAt) <= Date.now()) return [];
    const actors = matches[0].actorIds;
    if (actors && (!actorId || !actors.includes(actorId))) return [];
    return normalizeCapabilities(matches[0].capabilities);
  } catch {
    return [];
  }
}
function buildFederationMarketplacePayload(
  input: FederationMarketplaceCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean,
  actorId?: string
): Record<string, unknown> {
  const offeredCapabilities = normalizeCapabilities(input.offeredCapabilities);
  const requestedCapabilities = normalizeCapabilities(input.requestedCapabilities);
  const authorized = degraded ? [] : partnerCapabilities(tenantId, input.partnerOrgId, undefined, actorId);
  const negotiatedCapabilities = intersectCapabilities(
    authorized,
    intersectCapabilities(offeredCapabilities, requestedCapabilities)
  );
  const canonicalEnvelope = JSON.stringify({
    tenantId,
    contractVersion: FEDERATION_MARKETPLACE_CONTRACT_VERSION,
    partnerOrgId: input.partnerOrgId,
    offeredCapabilities,
    requestedCapabilities,
    negotiatedCapabilities,
    negotiationLatencyMs: input.negotiationLatencyMs,
  });
  const federationLinkDigest = createHash("sha256").update(canonicalEnvelope).digest("hex");
  const handshakeSignature = createHmac("sha256", signingSecret).update(federationLinkDigest).digest("hex");
  const slaCompliant = input.negotiationLatencyMs < FEDERATION_MARKETPLACE_SLA_TARGET_NEGOTIATION_MS;

  return {
    contractVersion: FEDERATION_MARKETPLACE_CONTRACT_VERSION,
    partnerOrgId: input.partnerOrgId,
    offeredCapabilities,
    requestedCapabilities,
    negotiatedCapabilities,
    negotiationLatencyMs: input.negotiationLatencyMs,
    federationLinkDigest,
    handshakeSignature,
    slaTargetNegotiationMs: FEDERATION_MARKETPLACE_SLA_TARGET_NEGOTIATION_MS,
    slaCompliant,
    degradedFallback: degraded,
  };
}

function federationRequest(deps: FederationMarketplacePrismaDeps) {
  let actorId: string | undefined;
  function permitted(tenantId: string, payloadJson: string) {
    const value = JSON.parse(payloadJson);
    const grants = partnerCapabilities(tenantId, value.partnerOrgId, undefined, actorId);
    return (
      Array.isArray(value.negotiatedCapabilities) &&
      value.negotiatedCapabilities.every((item: unknown) => typeof item === "string" && grants.includes(item))
    );
  }
  class FederationRepository extends PrismaAlcalenStateRepository {
    override async listActive(tenantId: string, status?: string) {
      const rows = await super.listActive(tenantId, status);
      return rows.filter((row) => permitted(tenantId, row.payloadJson));
    }
    override async findActiveById(tenantId: string, id: string) {
      const row = await super.findActiveById(tenantId, id);
      return row && permitted(tenantId, row.payloadJson) ? row : null;
    }
    override async createOrDeduplicate(
      params: Parameters<PrismaAlcalenStateRepository["createOrDeduplicate"]>[0]
    ) {
      const out = await super.createOrDeduplicate(params);
      if (!permitted(params.tenantId, out.record.payloadJson))
        throw new AlcalenDomainInvariantError(403, "GRANT_REVOKED", "Partner grant is no longer active");
      return out;
    }
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await super.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion || row.status === "REVOKED") return conflict;
      if (params.status === "REVOKED")
        return super.updateWithOptimisticLock({
          ...params,
          payload: { negotiatedCapabilities: [], federationLinkDigest: null, handshakeSignature: null },
        });
      if (!permitted(params.tenantId, row.payloadJson)) return conflict;
      const prior = JSON.parse(row.payloadJson);
      const input = federationMarketplaceCreateSchema.parse({ ...prior, ...params.payload });
      const payload = buildFederationMarketplacePayload(
        input,
        params.tenantId,
        deps.signingSecret,
        prior.degradedFallback === true,
        actorId
      );
      const grants = payload.negotiatedCapabilities;
      if (!Array.isArray(grants) || grants.some((value) => !prior.negotiatedCapabilities.includes(value)))
        return conflict;
      if ((params.status ?? row.status) === "NEGOTIATED" && !grants.length) return conflict;
      return super.updateWithOptimisticLock({ ...params, payload });
    }
  }
  const repository = new FederationRepository(
    FEDERATION_MARKETPLACE_FEATURE_ID,
    deps.prisma.alcalenEcosystemFederationLinkF37,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<
    FederationMarketplaceCreateInput,
    FederationMarketplaceUpdateInput
  >({
    featureId: FEDERATION_MARKETPLACE_FEATURE_ID,
    eventType: FEDERATION_MARKETPLACE_EVENT_TYPE,
    routePath: FEDERATION_MARKETPLACE_ROUTE_PATH,
    repository,
    resolveAuth: async (request) => {
      const auth = await deps.resolveAuth(request);
      if (auth.ok) actorId = auth.actor.actorId;
      return auth;
    },
    signingSecret: deps.signingSecret,
    createSchema: federationMarketplaceCreateSchema,
    updateSchema: federationMarketplaceUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.fedNodes && input.fedEdges ? { nodes: input.fedNodes, edges: input.fedEdges } : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildFederationMarketplacePayload(input, actor.tenantId, deps.signingSecret, degraded, actor.actorId),
  });
}

function createFederationMarketplacePrismaRouteHandlers(deps: FederationMarketplacePrismaDeps) {
  const { limiter, circuit } = federationRequest(deps);
  // Identity and live grants must not carry over to another request on the shared router.
  const context = () => federationRequest({ ...deps, rateLimiter: limiter, circuitBreaker: circuit });
  return {
    limiter,
    circuit,
    GET: (request: Request) => context().GET(request),
    POST: (...args: Parameters<ReturnType<typeof federationRequest>["POST"]>) => context().POST(...args),
    PATCH: (request: Request) => context().PATCH(request),
    DELETE: (request: Request) => context().DELETE(request),
  };
}
export {
  partnerCapabilities,
  buildFederationMarketplacePayload,
  createFederationMarketplacePrismaRouteHandlers,
  FEDERATION_MARKETPLACE_CONTRACT_VERSION,
  FEDERATION_MARKETPLACE_EVENT_TYPE,
  FEDERATION_MARKETPLACE_FEATURE_ID,
  FEDERATION_MARKETPLACE_ROUTE_PATH,
  FEDERATION_MARKETPLACE_SLA_TARGET_NEGOTIATION_MS,
  federationMarketplaceCreateSchema,
  federationMarketplaceUpdateSchema,
  intersectCapabilities,
};
export type {
  FederationLinkStatus,
  FederationMarketplaceCreateInput,
  FederationMarketplacePrismaDeps,
  FederationMarketplaceUpdateInput,
};
