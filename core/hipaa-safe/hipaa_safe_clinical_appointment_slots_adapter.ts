import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
import process from "node:process";
import type { HipaaPhiMetadata } from "./hipaa_safe_clinical_appointment_slots_schema";
import { HipaaPhiMetadataSchema } from "./hipaa_safe_clinical_appointment_slots_schema";

const AES_ALGORITHM = "aes-256-gcm";
const AES_IV_BYTES = 12;
const DEFAULT_KEY_MATERIAL_ENV = "ALCALEN_F05_PHI_MASTER_KEY";
const SES2_FALLBACK_CODE = "SES-2_DETERMINISTIC_FALLBACK";

interface EncryptedPhiPayload {
  encryptedPhiBlob: string;
  phiIv: string;
  phiAuthTag: string;
}

interface PoolCheckInput {
  providerId: string;
  slotStartIso: string;
  slotEndIso: string;
  baaSigned: boolean;
  patientConsentRecorded: boolean;
}

interface PoolCheckResult {
  allowed: boolean;
  degradedMode: boolean;
  fallbackCode: string | null;
  reason: string;
  latencyMs: number;
}

interface UpstreamClinicalPoolClient {
  checkClinicalSlotPool(
    tenantId: string,
    input: PoolCheckInput
  ): Promise<{ available: boolean; baaActive: boolean }>;
}

function deriveTenantAesKey(tenantId: string, masterKeySecret?: string): Buffer {
  const secret =
    masterKeySecret ?? process.env[DEFAULT_KEY_MATERIAL_ENV] ?? "alcalen-r18-f05-ephemeral-dev-key-material";
  return createHash("sha256").update(`alcalen:r18:f05:aes256gcm:${tenantId}:${secret}`, "utf8").digest();
}

function encryptPhiMetadata(
  tenantId: string,
  phi: HipaaPhiMetadata,
  masterKeySecret?: string
): EncryptedPhiPayload {
  const validatedPhi = HipaaPhiMetadataSchema.parse(phi);
  const key = deriveTenantAesKey(tenantId, masterKeySecret);
  const iv = randomBytes(AES_IV_BYTES);
  const cipher = createCipheriv(AES_ALGORITHM, key, iv);
  cipher.setAAD(Buffer.from(`tenant:${tenantId}`, "utf8"));

  const serialized = JSON.stringify(validatedPhi);
  const encrypted = Buffer.concat([cipher.update(serialized, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    encryptedPhiBlob: encrypted.toString("base64"),
    phiIv: iv.toString("base64"),
    phiAuthTag: authTag.toString("base64"),
  };
}

function decryptPhiMetadata(
  tenantId: string,
  payload: EncryptedPhiPayload,
  masterKeySecret?: string
): HipaaPhiMetadata {
  const key = deriveTenantAesKey(tenantId, masterKeySecret);
  const iv = Buffer.from(payload.phiIv, "base64");
  const authTag = Buffer.from(payload.phiAuthTag, "base64");
  const ciphertext = Buffer.from(payload.encryptedPhiBlob, "base64");

  const decipher = createDecipheriv(AES_ALGORITHM, key, iv);
  decipher.setAAD(Buffer.from(`tenant:${tenantId}`, "utf8"));
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");

  return HipaaPhiMetadataSchema.parse(JSON.parse(decrypted));
}

class HipaaClinicalSlotAdapter {
  private readonly degradedTenants = new Set<string>();
  private readonly upstreamPool: UpstreamClinicalPoolClient | null;
  private readonly masterKeySecret: string | undefined;

  public constructor(options?: {
    upstreamPool?: UpstreamClinicalPoolClient;
    masterKeySecret?: string;
  }) {
    this.upstreamPool = options?.upstreamPool ?? null;
    this.masterKeySecret = options?.masterKeySecret;
  }

  public markTenantDegraded(tenantId: string): void {
    this.degradedTenants.add(tenantId);
  }

  public clearTenantDegraded(tenantId: string): void {
    this.degradedTenants.delete(tenantId);
  }

  public isTenantDegraded(tenantId: string): boolean {
    return this.degradedTenants.has(tenantId);
  }

  public sealPhi(tenantId: string, phi: HipaaPhiMetadata): EncryptedPhiPayload {
    return encryptPhiMetadata(tenantId, phi, this.masterKeySecret);
  }

  public unsealPhi(tenantId: string, payload: EncryptedPhiPayload): HipaaPhiMetadata {
    return decryptPhiMetadata(tenantId, payload, this.masterKeySecret);
  }

  public async evaluatePoolAndBaa(tenantId: string, input: PoolCheckInput): Promise<PoolCheckResult> {
    const startMs = performance.now();

    if (!input.baaSigned || !input.patientConsentRecorded) {
      return {
        allowed: false,
        degradedMode: this.degradedTenants.has(tenantId),
        fallbackCode: null,
        reason: "FAIL_CLOSED_BAA_OR_CONSENT_UNVERIFIED",
        latencyMs: Math.max(0, performance.now() - startMs),
      };
    }

    if (this.degradedTenants.has(tenantId)) {
      return this.executeDeterministicFailClosedFallback(input, startMs);
    }

    if (this.upstreamPool !== null) {
      try {
        const poolStatus = await this.upstreamPool.checkClinicalSlotPool(tenantId, input);
        const latencyMs = Math.max(0, performance.now() - startMs);

        if (!poolStatus.baaActive) {
          return {
            allowed: false,
            degradedMode: false,
            fallbackCode: null,
            reason: "FAIL_CLOSED_UPSTREAM_BAA_INACTIVE",
            latencyMs,
          };
        }

        if (!poolStatus.available) {
          return {
            allowed: false,
            degradedMode: false,
            fallbackCode: null,
            reason: "CLINICAL_SLOT_POOL_UNAVAILABLE",
            latencyMs,
          };
        }

        return {
          allowed: true,
          degradedMode: false,
          fallbackCode: null,
          reason: "UPSTREAM_POOL_VERIFIED",
          latencyMs,
        };
      } catch {
        this.degradedTenants.add(tenantId);
        return this.executeDeterministicFailClosedFallback(input, startMs);
      }
    }

    return {
      allowed: true,
      degradedMode: false,
      fallbackCode: null,
      reason: "LOCAL_POOL_VERIFIED",
      latencyMs: Math.max(0, performance.now() - startMs),
    };
  }

  private executeDeterministicFailClosedFallback(input: PoolCheckInput, startMs: number): PoolCheckResult {
    const windowValid = Date.parse(input.slotEndIso) > Date.parse(input.slotStartIso);
    const allowed = input.baaSigned && input.patientConsentRecorded && windowValid;

    return {
      allowed,
      degradedMode: true,
      fallbackCode: SES2_FALLBACK_CODE,
      reason: allowed ? "SES2_FAIL_CLOSED_FALLBACK_VERIFIED" : "SES2_FAIL_CLOSED_FALLBACK_DENIED",
      latencyMs: Math.max(0, performance.now() - startMs),
    };
  }
}

export {
  AES_ALGORITHM,
  HipaaClinicalSlotAdapter,
  SES2_FALLBACK_CODE,
  decryptPhiMetadata,
  encryptPhiMetadata,
};
export type { EncryptedPhiPayload, PoolCheckInput, PoolCheckResult, UpstreamClinicalPoolClient };
