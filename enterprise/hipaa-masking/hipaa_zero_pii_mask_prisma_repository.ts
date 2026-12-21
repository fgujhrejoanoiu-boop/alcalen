import { createCipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import type { AlcalenBatch11PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  deriveHkdfKey,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  AlcalenDomainInvariantError,
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const PHI_LEAK_PATTERNS = [
  /\b\d{3}-\d{2}-\d{4}\b/g,
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  /(?:\+?\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g,
];

function countPhiMatches(text: string): number {
  let count = 0;
  for (const pattern of PHI_LEAK_PATTERNS) {
    pattern.lastIndex = 0;
    const matches = text.match(pattern);
    if (matches) {
      count += matches.length;
    }
  }
  return count;
}

const hipaaZeroPiiMaskCreateSchema = z
  .object({
    bookingId: z.string().min(1).max(128),
    calendarProvider: z.enum(["google", "microsoft_graph"]),
    r33BaaAgreementId: z.string().min(4).max(128),
    r22RebacScopeId: z.string().min(2).max(128),
    r08VaultKeyId: z.string().min(4).max(128),
    rawClinicalTitle: z.string().min(1).max(256),
    rawClinicalNotes: z.string().min(1).max(2048),
    staffRequestedMaskingEnabled: z.boolean().default(true),
    idempotencyKey: z.string().min(4).optional(),
    complianceNodes: z.array(z.string()).optional(),
    complianceEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  })
  .strict();

const hipaaZeroPiiMaskUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "REVOKED", "DEGRADED_FALLBACK"]).optional(),
});

type HipaaZeroPiiMaskCreateInput = z.infer<typeof hipaaZeroPiiMaskCreateSchema>;
type HipaaZeroPiiMaskUpdateInput = z.infer<typeof hipaaZeroPiiMaskUpdateSchema>;

interface HipaaZeroPiiMaskPrismaDeps {
  prisma: Pick<AlcalenBatch11PrismaClient, "alcalenHipaaZeroPiiMaskF55" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface MaskedCalendarSyncRecord {
  maskedExternalTitle: string;
  maskedExternalDescription: string;
  enforcedMaskOverrideApplied: boolean;
  phiLeakedCount: number;
  r08VaultEnvelope: {
    algorithm: "aes-256-gcm";
    vaultKeyId: string;
    ivHex: string;
    authTagHex: string;
    ciphertextHex: string;
  };
  wormAuditDigest: string;
}

function maskClinicalCalendarPayload(
  input: {
    tenantId: string;
    bookingId: string;
    r33BaaAgreementId: string;
    r08VaultKeyId: string;
    rawClinicalTitle: string;
    rawClinicalNotes: string;
    staffRequestedMaskingEnabled: boolean;
  },
  signingSecret: string
): MaskedCalendarSyncRecord {
  const key = deriveHkdfKey(
    signingSecret,
    `${input.tenantId}:${input.r08VaultKeyId}`,
    "alcalen-r18-f55-aes256gcm",
    32
  );
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const plaintext = JSON.stringify({
    rawClinicalTitle: input.rawClinicalTitle,
    rawClinicalNotes: input.rawClinicalNotes,
  });
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const refCode = createHash("sha256")
    .update(`${input.tenantId}|${input.bookingId}`)
    .digest("hex")
    .slice(0, 10)
    .toUpperCase();

  const maskedExternalTitle = `Clinical Appointment #${refCode}`;
  const maskedExternalDescription =
    "Protected by HIPAA Zero-PII Masking. Open Alcalen R08 Vault to view details.";
  const phiLeakedCount = countPhiMatches(`${maskedExternalTitle}\n${maskedExternalDescription}`);
  const wormAuditDigest = createHmac("sha256", signingSecret)
    .update(
      `${input.tenantId}|${input.bookingId}|${input.r33BaaAgreementId}|${maskedExternalTitle}|${phiLeakedCount}`
    )
    .digest("hex");

  return {
    maskedExternalTitle,
    maskedExternalDescription,
    enforcedMaskOverrideApplied: !input.staffRequestedMaskingEnabled,
    phiLeakedCount,
    r08VaultEnvelope: {
      algorithm: "aes-256-gcm",
      vaultKeyId: input.r08VaultKeyId,
      ivHex: iv.toString("hex"),
      authTagHex: authTag.toString("hex"),
      ciphertextHex: encrypted.toString("hex"),
    },
    wormAuditDigest,
  };
}

type ClinicalScope = Pick<
  HipaaZeroPiiMaskCreateInput,
  "r33BaaAgreementId" | "r22RebacScopeId" | "r08VaultKeyId"
>;
function hasMaskingGrant(actor: { tenantId: string; actorId: string }, input: ClinicalScope) {
  let approved = false;
  try {
    const grants = z
      .array(
        z
          .object({
            tenantId: z.string(),
            actorId: z.string(),
            baa: z.string(),
            scope: z.string(),
            vault: z.string(),
            expiresAt: z.string().datetime(),
          })
          .strict()
      )
      .parse(JSON.parse(runtimeEnv.ALCALEN_MASKING_GRANTS ?? "[]"));
    approved = grants.some(
      (grant) =>
        grant.actorId === actor.actorId &&
        grant.tenantId === actor.tenantId &&
        grant.baa === input.r33BaaAgreementId &&
        grant.scope === input.r22RebacScopeId &&
        grant.vault === input.r08VaultKeyId &&
        Date.parse(grant.expiresAt) > Date.now()
    );
  } catch {
    approved = false;
  }
  return approved;
}

class ScopedMaskRepository extends PrismaAlcalenStateRepository {
  actorId?: string;
  private visible(row: { status: string; tenantId: string; payloadJson: string }) {
    if (!this.actorId || row.status === "REVOKED") return false;
    const payload = JSON.parse(row.payloadJson);
    return hasMaskingGrant({ tenantId: row.tenantId, actorId: this.actorId }, payload);
  }
  override async listActive(tenantId: string, status?: string) {
    return (await super.listActive(tenantId, status)).filter((row) => this.visible(row));
  }
  override async findActiveById(tenantId: string, id: string) {
    const row = await super.findActiveById(tenantId, id);
    return row && this.visible(row) ? row : null;
  }
  override async createOrDeduplicate(
    params: Parameters<PrismaAlcalenStateRepository["createOrDeduplicate"]>[0]
  ) {
    const result = await super.createOrDeduplicate(params);
    if (!this.visible(result.record))
      throw new AlcalenDomainInvariantError(403, "MASKING_GRANT_REQUIRED", "Clinical policy denied");
    return result;
  }
  override async updateWithOptimisticLock(
    params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
  ) {
    if (!(await this.findActiveById(params.tenantId, params.id)))
      return { updated: false, reason: "NOT_FOUND" } as const;
    return super.updateWithOptimisticLock(params);
  }
}
function createHipaaZeroPiiMaskPrismaRouteHandlers(deps: HipaaZeroPiiMaskPrismaDeps) {
  const circuit = deps.circuitBreaker ?? new TenantCircuitBreaker();
  const limiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  // Never keep the actor on a shared handler. Only throttling and circuit state span requests.
  function requestHandlers() {
    const repository = new ScopedMaskRepository(
      "R18-F55",
      deps.prisma.alcalenHipaaZeroPiiMaskF55,
      deps.prisma.alcalenUsageLedger
    );

    return createAlcalenFeatureRouteHandlers<HipaaZeroPiiMaskCreateInput, HipaaZeroPiiMaskUpdateInput>({
      featureId: "R18-F55",
      eventType: "com.meridian.r18.hipaa_baa_zero_pii_calendar_masking.v1",
      routePath: "/api/v2/alcalen/hipaa-baa-zero-pii-calendar-masking",
      repository,
      resolveAuth: async (args) => {
        const decision = await deps.resolveAuth(args);
        if (decision.ok) repository.actorId = decision.actor.actorId;
        return decision;
      },
      signingSecret: deps.signingSecret,
      createSchema: hipaaZeroPiiMaskCreateSchema,
      updateSchema: hipaaZeroPiiMaskUpdateSchema,
      circuitBreaker: circuit,
      rateLimiter: limiter,
      extractDag: (input) =>
        input.complianceNodes && input.complianceEdges
          ? { nodes: input.complianceNodes, edges: input.complianceEdges }
          : null,
      computeDomainPayload: (input, actor) => {
        const approved = hasMaskingGrant(actor, input);
        if (!approved)
          throw new AlcalenDomainInvariantError(403, "MASKING_GRANT_REQUIRED", "Clinical policy denied");
        const masked = maskClinicalCalendarPayload(
          {
            tenantId: actor.tenantId,
            bookingId: input.bookingId,
            r33BaaAgreementId: input.r33BaaAgreementId,
            r08VaultKeyId: input.r08VaultKeyId,
            rawClinicalTitle: input.rawClinicalTitle,
            rawClinicalNotes: input.rawClinicalNotes,
            staffRequestedMaskingEnabled: input.staffRequestedMaskingEnabled,
          },
          deps.signingSecret
        );

        return {
          bookingId: input.bookingId,
          calendarProvider: input.calendarProvider,
          r33BaaAgreementId: input.r33BaaAgreementId,
          r22RebacScopeId: input.r22RebacScopeId,
          r08VaultKeyId: input.r08VaultKeyId,
          maskedExternalTitle: masked.maskedExternalTitle,
          maskedExternalDescription: masked.maskedExternalDescription,
          enforcedMaskOverrideApplied: masked.enforcedMaskOverrideApplied,
          phiLeakedCount: masked.phiLeakedCount,
          hipaaBaaActive: approved,
          wormAuditImmutable: false,
          r08VaultEnvelope: masked.r08VaultEnvelope,
          wormAuditDigest: masked.wormAuditDigest,
        };
      },
    });
  }
  type Handlers = ReturnType<typeof requestHandlers>;
  return {
    circuit,
    limiter,
    GET: (...args: Parameters<Handlers["GET"]>) => requestHandlers().GET(...args),
    POST: (...args: Parameters<Handlers["POST"]>) => requestHandlers().POST(...args),
    PATCH: (...args: Parameters<Handlers["PATCH"]>) => requestHandlers().PATCH(...args),
    DELETE: (...args: Parameters<Handlers["DELETE"]>) => requestHandlers().DELETE(...args),
  };
}

export {
  createHipaaZeroPiiMaskPrismaRouteHandlers,
  hipaaZeroPiiMaskCreateSchema,
  hipaaZeroPiiMaskUpdateSchema,
  maskClinicalCalendarPayload,
};
export type {
  HipaaZeroPiiMaskCreateInput,
  HipaaZeroPiiMaskPrismaDeps,
  HipaaZeroPiiMaskUpdateInput,
  MaskedCalendarSyncRecord,
};
