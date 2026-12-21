import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import type { AlcalenBatch4PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  AlcalenDomainInvariantError,
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const r08E2eeVaultCreateSchema = z.object({
  vaultScope: z.enum(["clinical_notes", "pii_intake", "legal_nda", "payment_metadata"]),
  plaintextSecret: z.string().min(1).max(8192),
  keyVersion: z.number().int().min(1).max(1000).default(1),
  rebacRelation: z.enum(["owner", "admin", "editor", "viewer"]).default("owner"),
  idempotencyKey: z.string().min(4).optional(),
  policyNodes: z.array(z.string()).optional(),
  policyEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const r08E2eeVaultUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "KEY_ROTATING", "REVOKED", "DEGRADED_FALLBACK"]).optional(),
  keyVersion: z.never().optional(),
});

type R08E2eeVaultCreateInput = z.infer<typeof r08E2eeVaultCreateSchema>;
type R08E2eeVaultUpdateInput = z.infer<typeof r08E2eeVaultUpdateSchema>;

interface R08E2eeVaultPrismaDeps {
  prisma: Pick<AlcalenBatch4PrismaClient, "alcalenSecurityAuditLedgerF18" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface AesGcmEnvelope {
  algorithm: "aes-256-gcm";
  keyVersion: number;
  ivBase64: string;
  authTagBase64: string;
  ciphertextBase64: string;
}

function deriveTenantAesKey(signingSecret: string, tenantId: string, keyVersion: number): Buffer {
  return createHash("sha256").update(`${signingSecret}:${tenantId}:v${keyVersion}`).digest();
}

function encryptVaultEnvelope(
  plaintext: string,
  signingSecret: string,
  tenantId: string,
  keyVersion: number
): AesGcmEnvelope {
  const key = deriveTenantAesKey(signingSecret, tenantId, keyVersion);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`${tenantId}:v${keyVersion}`, "utf8"));
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    algorithm: "aes-256-gcm",
    keyVersion,
    ivBase64: iv.toString("base64"),
    authTagBase64: authTag.toString("base64"),
    ciphertextBase64: encrypted.toString("base64"),
  };
}

function decryptVaultEnvelope(envelope: AesGcmEnvelope, signingSecret: string, tenantId: string): string {
  const key = deriveTenantAesKey(signingSecret, tenantId, envelope.keyVersion);
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.ivBase64, "base64"));
  decipher.setAAD(Buffer.from(`${tenantId}:v${envelope.keyVersion}`, "utf8"));
  decipher.setAuthTag(Buffer.from(envelope.authTagBase64, "base64"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(envelope.ciphertextBase64, "base64")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

function createR08E2eeVaultPrismaRouteHandlers(deps: R08E2eeVaultPrismaDeps) {
  class DecisionRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      if (row.version !== params.expectedVersion || row.status === "REVOKED")
        return { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (params.status === "REVOKED")
        return super.updateWithOptimisticLock({
          ...params,
          payload: { envelope: null, rebacDecisionProof: null, rebacRelation: null },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new DecisionRepository(
    "R18-F18",
    deps.prisma.alcalenSecurityAuditLedgerF18,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<R08E2eeVaultCreateInput, R08E2eeVaultUpdateInput>({
    featureId: "R18-F18",
    eventType: "com.meridian.r18.r08_zero_knowledge_e2ee_sensitive_vault_mode.v1",
    routePath: "/api/v2/alcalen/r08-zero-knowledge-e2ee-sensitive-vault-mode",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: r08E2eeVaultCreateSchema,
    updateSchema: r08E2eeVaultUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.policyNodes && input.policyEdges ? { nodes: input.policyNodes, edges: input.policyEdges } : null,
    computeDomainPayload: (input, actor, degraded) => {
      const vaultKey = runtimeEnv.ALCALEN_VAULT_KEY;
      if (
        degraded ||
        !vaultKey ||
        !/^[0-9a-f]{64}$/i.test(vaultKey) ||
        vaultKey === deps.signingSecret ||
        vaultKey === runtimeEnv.CALENDSO_ENCRYPTION_KEY
      )
        throw new AlcalenDomainInvariantError(403, "VAULT_UNAVAILABLE", "Dedicated vault key required");
      const envelope = encryptVaultEnvelope(
        input.plaintextSecret,
        vaultKey,
        actor.tenantId,
        input.keyVersion
      );
      const rebacProof = createHash("sha256")
        .update(`${actor.tenantId}:${input.vaultScope}:${input.rebacRelation}:${actor.actorId}`)
        .digest("hex");
      return {
        contractVersion: "contracts.auth.rebac.grpc.v1",
        vaultScope: input.vaultScope,
        zeroKnowledgeMode: false,
        envelope,
        rebacRelation: input.rebacRelation,
        rebacDecisionProof: rebacProof,
        slaTargetP99Ms: 6,
        degradedFallback: degraded,
      };
    },
  });
}

export {
  createR08E2eeVaultPrismaRouteHandlers,
  decryptVaultEnvelope,
  encryptVaultEnvelope,
  r08E2eeVaultCreateSchema,
  r08E2eeVaultUpdateSchema,
};
export type { AesGcmEnvelope, R08E2eeVaultCreateInput, R08E2eeVaultPrismaDeps, R08E2eeVaultUpdateInput };
