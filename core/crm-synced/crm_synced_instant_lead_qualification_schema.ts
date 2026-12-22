import { z } from "zod";

const CrmProviderSchema = z.enum(["SALESFORCE", "HUBSPOT", "PIPEDRIVE", "INTERNAL"]);
const QualificationTierSchema = z.enum(["ENTERPRISE", "MID_MARKET", "SMB", "UNQUALIFIED"]);
const LeadQualificationStatusSchema = z.enum([
  "PENDING",
  "QUALIFIED",
  "DISQUALIFIED",
  "DEGRADED_FALLBACK",
  "CANCELLED",
]);

const LeadRecordInputSchema = z.object({
  leadEmail: z.string().email().max(256),
  companyDomain: z.string().min(2).max(128),
  employeeCount: z.number().int().min(1).max(1_000_000),
  annualRevenueUsd: z.number().nonnegative(),
  intentSignals: z.array(z.string().min(1).max(64)).max(20),
  crmAccountId: z.string().min(1).max(128).optional(),
});

const CrmLeadQualificationRequestSchema = z.object({
  schemaVersion: z.literal("internal.core.v1"),
  idempotencyKey: z.string().min(8).max(256),
  crmProvider: CrmProviderSchema,
  minQualificationScore: z.number().int().min(1).max(100),
  maxBatchConcurrency: z.number().int().min(1).max(32).default(8),
  lead: LeadRecordInputSchema,
});

const CrmLeadQualificationUpdateSchema = z.object({
  status: z.enum(["QUALIFIED", "DISQUALIFIED", "DEGRADED_FALLBACK", "CANCELLED"]),
  expectedVersion: z.number().int().min(1),
  note: z.string().min(1).max(256).optional(),
});

const CrmLeadQualificationStateSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().min(1),
  idempotencyKey: z.string().min(8),
  version: z.number().int().min(1),
  status: LeadQualificationStatusSchema,
  qualificationTier: QualificationTierSchema,
  leadScore: z.number().int().min(0).max(100),
  crmProvider: CrmProviderSchema,
  crmMatchedOwnerId: z.string().nullable(),
  cacheHit: z.boolean(),
  fallbackUsed: z.boolean(),
  measuredLatencyMs: z.number().nonnegative(),
  inputDigest: z.string().length(64),
  payloadJson: z.string(),
  auditChecksum: z.string().length(64),
  eventType: z.literal("com.meridian.r18.crm_synced_instant_lead_qualification.v1"),
  createdAt: z.string(),
  updatedAt: z.string(),
});

type CrmProvider = z.infer<typeof CrmProviderSchema>;
type QualificationTier = z.infer<typeof QualificationTierSchema>;
type LeadQualificationStatus = z.infer<typeof LeadQualificationStatusSchema>;
type LeadRecordInput = z.infer<typeof LeadRecordInputSchema>;
type CrmLeadQualificationRequest = z.infer<typeof CrmLeadQualificationRequestSchema>;
type CrmLeadQualificationUpdate = z.infer<typeof CrmLeadQualificationUpdateSchema>;
type CrmLeadQualificationState = z.infer<typeof CrmLeadQualificationStateSchema>;

interface CrmLeadStreamFrame {
  sequence: number;
  phase: "ingested" | "crm_enriched" | "scored" | "persisted";
  tenantId: string;
  stateId: string;
  cacheHit: boolean;
  fallbackUsed: boolean;
  timestamp: string;
}

export {
  CrmLeadQualificationRequestSchema,
  CrmLeadQualificationStateSchema,
  CrmLeadQualificationUpdateSchema,
  CrmProviderSchema,
  LeadQualificationStatusSchema,
  LeadRecordInputSchema,
  QualificationTierSchema,
};
export type {
  CrmLeadQualificationRequest,
  CrmLeadQualificationState,
  CrmLeadQualificationUpdate,
  CrmLeadStreamFrame,
  CrmProvider,
  LeadQualificationStatus,
  LeadRecordInput,
  QualificationTier,
};
