import { createCipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import type { AlcalenBatch11PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import { deriveHkdfKey } from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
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
  status: z.enum(["ACTIVE", "LOCKED_WORM", "REVOKED", "DEGRADED_FALLBACK"]).optional(),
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

function createHipaaZeroPiiMaskPrismaRouteHandlers(deps: HipaaZeroPiiMaskPrismaDeps) {
  const repository = new PrismaAlcalenStateRepository(
    "R18-F55",
    deps.prisma.alcalenHipaaZeroPiiMaskF55,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<HipaaZeroPiiMaskCreateInput, HipaaZeroPiiMaskUpdateInput>({
    featureId: "R18-F55",
    eventType: "com.meridian.r18.hipaa_baa_zero_pii_calendar_masking.v1",
    routePath: "/api/v2/alcalen/hipaa-baa-zero-pii-calendar-masking",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: hipaaZeroPiiMaskCreateSchema,
    updateSchema: hipaaZeroPiiMaskUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.complianceNodes && input.complianceEdges
        ? { nodes: input.complianceNodes, edges: input.complianceEdges }
        : null,
    computeDomainPayload: (input, actor) => {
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
