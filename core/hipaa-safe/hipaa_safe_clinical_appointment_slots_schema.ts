import { z } from "zod";

const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/;

const HipaaPolicyConditionKeySchema = z.enum([
  "baa_signed",
  "patient_consent",
  "minimum_necessary",
  "tls_in_transit",
  "phi_encrypted",
  "provider_licensed",
]);

const HipaaPolicyEffectSchema = z.enum(["ALLOW", "DENY", "REQUIRE_ENCRYPTION"]);

const HipaaPolicyRuleSchema = z
  .object({
    ruleId: z.string().trim().min(1).max(128),
    description: z.string().trim().min(1).max(512),
    dependsOn: z.array(z.string().trim().min(1).max(128)).max(32).default([]),
    effect: HipaaPolicyEffectSchema,
    conditionKey: HipaaPolicyConditionKeySchema,
    requiredValue: z.boolean(),
  })
  .strict();

const HipaaPhiMetadataSchema = z
  .object({
    patientRef: z.string().trim().min(1).max(128),
    clinicalReasonCode: z.string().trim().min(1).max(64),
    insurancePlanCode: z.string().trim().min(1).max(64).optional(),
    notesCipherHint: z.string().trim().max(256).optional(),
  })
  .strict();

const HipaaClinicalSlotRequestSchema = z
  .object({
    schemaVersion: z.literal("v1").default("v1"),
    slotId: z.string().trim().min(1).max(128).optional(),
    providerId: z.string().trim().min(1).max(128),
    slotStartIso: z.string().datetime({ offset: true }),
    slotEndIso: z.string().datetime({ offset: true }),
    baaSigned: z.boolean(),
    patientConsentRecorded: z.boolean(),
    minimumNecessaryVerified: z.boolean().default(true),
    tlsInTransitVerified: z.boolean().default(true),
    providerLicensed: z.boolean().default(true),
    policyRules: z.array(HipaaPolicyRuleSchema).min(1).max(64),
    phiMetadata: HipaaPhiMetadataSchema,
    expectedVersion: z.number().int().positive().optional(),
  })
  .strict()
  .refine((data) => Date.parse(data.slotEndIso) > Date.parse(data.slotStartIso), {
    message: "slotEndIso must be strictly after slotStartIso",
    path: ["slotEndIso"],
  });

const HipaaSlotStatusSchema = z.enum(["ACTIVE", "LOCKED", "CANCELLED", "DEGRADED_FALLBACK"]);

const HipaaClinicalSlotUpdateSchema = z
  .object({
    schemaVersion: z.literal("v1").default("v1"),
    expectedVersion: z.number().int().positive(),
    status: HipaaSlotStatusSchema.optional(),
    slotStartIso: z.string().datetime({ offset: true }).optional(),
    slotEndIso: z.string().datetime({ offset: true }).optional(),
    baaSigned: z.boolean().optional(),
    patientConsentRecorded: z.boolean().optional(),
    minimumNecessaryVerified: z.boolean().optional(),
    tlsInTransitVerified: z.boolean().optional(),
    providerLicensed: z.boolean().optional(),
    policyRules: z.array(HipaaPolicyRuleSchema).min(1).max(64).optional(),
    phiMetadata: HipaaPhiMetadataSchema.optional(),
  })
  .strict()
  .refine(
    (data) => {
      if (data.slotStartIso !== undefined && data.slotEndIso !== undefined) {
        return Date.parse(data.slotEndIso) > Date.parse(data.slotStartIso);
      }
      return true;
    },
    {
      message: "slotEndIso must be strictly after slotStartIso",
      path: ["slotEndIso"],
    }
  );

const HipaaSlotStateSchema = z
  .object({
    id: z.string().trim().min(1).max(128),
    tenantId: z.string().trim().min(1).max(128),
    idempotencyKey: z.string().trim().min(1).max(256),
    version: z.number().int().positive(),
    status: HipaaSlotStatusSchema,
    providerId: z.string().trim().min(1).max(128),
    slotStartIso: z.string().datetime({ offset: true }),
    slotEndIso: z.string().datetime({ offset: true }),
    encryptedPhiBlob: z.string().min(1),
    phiIv: z.string().min(1),
    phiAuthTag: z.string().min(1),
    prevAuditHash: z.string().regex(SHA256_HEX_REGEX),
    auditChecksum: z.string().regex(SHA256_HEX_REGEX),
    policyDigest: z.string().regex(SHA256_HEX_REGEX),
    degradedMode: z.boolean(),
    createdAt: z.string().datetime({ offset: true }),
    updatedAt: z.string().datetime({ offset: true }),
  })
  .strict();

const HipaaAuditActionSchema = z.enum(["CREATE", "UPDATE", "DELETE", "DEGRADED_FALLBACK", "POLICY_DENIED"]);

const HipaaAuditLinkSchema = z
  .object({
    id: z.string().trim().min(1).max(128),
    tenantId: z.string().trim().min(1).max(128),
    slotStateId: z.string().trim().min(1).max(128),
    sequenceNo: z.number().int().positive(),
    action: HipaaAuditActionSchema,
    actorId: z.string().trim().min(1).max(128),
    prevAuditHash: z.string().regex(SHA256_HEX_REGEX),
    auditChecksum: z.string().regex(SHA256_HEX_REGEX),
    policyDigest: z.string().regex(SHA256_HEX_REGEX),
    degradedMode: z.boolean(),
    latencyMs: z.number().nonnegative(),
    createdAt: z.string().datetime({ offset: true }),
  })
  .strict();

type HipaaPolicyConditionKey = z.infer<typeof HipaaPolicyConditionKeySchema>;
type HipaaPolicyEffect = z.infer<typeof HipaaPolicyEffectSchema>;
type HipaaPolicyRule = z.infer<typeof HipaaPolicyRuleSchema>;
type HipaaPhiMetadata = z.infer<typeof HipaaPhiMetadataSchema>;
type HipaaClinicalSlotRequest = z.infer<typeof HipaaClinicalSlotRequestSchema>;
type HipaaClinicalSlotUpdate = z.infer<typeof HipaaClinicalSlotUpdateSchema>;
type HipaaSlotStatus = z.infer<typeof HipaaSlotStatusSchema>;
type HipaaSlotState = z.infer<typeof HipaaSlotStateSchema>;
type HipaaAuditAction = z.infer<typeof HipaaAuditActionSchema>;
type HipaaAuditLink = z.infer<typeof HipaaAuditLinkSchema>;

export {
  HipaaAuditActionSchema,
  HipaaAuditLinkSchema,
  HipaaClinicalSlotRequestSchema,
  HipaaClinicalSlotUpdateSchema,
  HipaaPhiMetadataSchema,
  HipaaPolicyConditionKeySchema,
  HipaaPolicyEffectSchema,
  HipaaPolicyRuleSchema,
  HipaaSlotStateSchema,
  HipaaSlotStatusSchema,
  SHA256_HEX_REGEX,
};
export type {
  HipaaAuditAction,
  HipaaAuditLink,
  HipaaClinicalSlotRequest,
  HipaaClinicalSlotUpdate,
  HipaaPhiMetadata,
  HipaaPolicyConditionKey,
  HipaaPolicyEffect,
  HipaaPolicyRule,
  HipaaSlotState,
  HipaaSlotStatus,
};
