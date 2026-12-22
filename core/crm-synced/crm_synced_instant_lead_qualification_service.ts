import { createHash, createHmac, randomUUID } from "node:crypto";
import type { CrmLeadSyncAdapter } from "./crm_synced_instant_lead_qualification_adapter";
import type { CrmLeadQualificationRepository } from "./crm_synced_instant_lead_qualification_repository";
import {
  type CrmLeadQualificationRequest,
  CrmLeadQualificationRequestSchema,
  type CrmLeadQualificationState,
  type CrmLeadQualificationUpdate,
  CrmLeadQualificationUpdateSchema,
  type CrmLeadStreamFrame,
  type LeadQualificationStatus,
  type LeadRecordInput,
  type QualificationTier,
} from "./crm_synced_instant_lead_qualification_schema";

interface DeterministicScoreCacheEntry {
  score: number;
  tier: QualificationTier;
}

function computeInputDigest(tenantId: string, lead: LeadRecordInput): string {
  const canonical = JSON.stringify({
    tenantId,
    companyDomain: lead.companyDomain.toLowerCase(),
    employeeCount: lead.employeeCount,
    annualRevenueUsd: lead.annualRevenueUsd,
    intentSignals: [...lead.intentSignals].sort(),
  });
  return createHash("sha256").update(canonical).digest("hex");
}

function computeAuditChecksum(secret: string, canonical: string): string {
  return createHmac("sha256", secret).update(canonical).digest("hex");
}

function scoreLeadDeterministic(lead: LeadRecordInput, accountBoost: number): DeterministicScoreCacheEntry {
  let score = accountBoost;
  if (lead.employeeCount >= 500) {
    score += 40;
  } else if (lead.employeeCount >= 100) {
    score += 25;
  } else if (lead.employeeCount >= 20) {
    score += 15;
  } else {
    score += 5;
  }

  if (lead.annualRevenueUsd >= 10_000_000) {
    score += 30;
  } else if (lead.annualRevenueUsd >= 1_000_000) {
    score += 20;
  } else if (lead.annualRevenueUsd >= 100_000) {
    score += 10;
  }

  score += Math.min(25, lead.intentSignals.length * 5);
  const clamped = Math.min(100, Math.max(0, score));

  let tier: QualificationTier = "UNQUALIFIED";
  if (clamped >= 75) {
    tier = "ENTERPRISE";
  } else if (clamped >= 50) {
    tier = "MID_MARKET";
  } else if (clamped >= 30) {
    tier = "SMB";
  }

  return { score: clamped, tier };
}

class CrmLeadQualificationService {
  private readonly repository: CrmLeadQualificationRepository;
  private readonly adapter: CrmLeadSyncAdapter;
  private readonly auditSecret: string;
  private readonly scoreCache = new Map<string, DeterministicScoreCacheEntry>();
  private readonly maxCacheEntries: number;

  constructor(params: {
    repository: CrmLeadQualificationRepository;
    adapter: CrmLeadSyncAdapter;
    auditSecret: string;
    maxCacheEntries?: number;
  }) {
    this.repository = params.repository;
    this.adapter = params.adapter;
    this.auditSecret = params.auditSecret;
    this.maxCacheEntries = params.maxCacheEntries ?? 2000;
  }

  async qualifyLead(
    tenantId: string,
    rawInput: unknown
  ): Promise<{
    state: CrmLeadQualificationState;
    deduplicated: boolean;
    frames: CrmLeadStreamFrame[];
  }> {
    const parsed: CrmLeadQualificationRequest = CrmLeadQualificationRequestSchema.parse(rawInput);

    const existing = await this.repository.findByIdempotencyKey(tenantId, parsed.idempotencyKey);
    if (existing) {
      return { state: existing, deduplicated: true, frames: [] };
    }

    const stateId = randomUUID();
    const frames: CrmLeadStreamFrame[] = [];
    const emit = (phase: CrmLeadStreamFrame["phase"], cacheHit: boolean, fallbackUsed: boolean): void => {
      frames.push({
        sequence: frames.length + 1,
        phase,
        tenantId,
        stateId,
        cacheHit,
        fallbackUsed,
        timestamp: new Date().toISOString(),
      });
    };

    emit("ingested", false, false);

    const enrichment = this.adapter.enrichLead(tenantId, parsed.crmProvider, parsed.lead);
    emit("crm_enriched", false, enrichment.fallbackUsed);

    const inputDigest = computeInputDigest(tenantId, parsed.lead);
    const cacheKey = `${inputDigest}:${enrichment.accountBoost}`;
    const cached = this.scoreCache.get(cacheKey);
    let cacheHit = false;
    let scored: DeterministicScoreCacheEntry;

    if (cached) {
      cacheHit = true;
      scored = cached;
    } else {
      scored = scoreLeadDeterministic(parsed.lead, enrichment.accountBoost);
      if (this.scoreCache.size >= this.maxCacheEntries) {
        const oldestKey = this.scoreCache.keys().next().value;
        if (oldestKey) {
          this.scoreCache.delete(oldestKey);
        }
      }
      this.scoreCache.set(cacheKey, scored);
    }

    emit("scored", cacheHit, enrichment.fallbackUsed);

    let status: LeadQualificationStatus = "DISQUALIFIED";
    if (enrichment.fallbackUsed) {
      status = "DEGRADED_FALLBACK";
    } else if (scored.score >= parsed.minQualificationScore) {
      status = "QUALIFIED";
    }

    const nowIso = new Date().toISOString();
    const payloadJson = JSON.stringify({
      companyDomain: parsed.lead.companyDomain,
      crmProvider: parsed.crmProvider,
      qualificationTier: scored.tier,
      leadScore: scored.score,
      crmMatchedOwnerId: enrichment.matchedOwnerId,
    });
    const auditChecksum = computeAuditChecksum(
      this.auditSecret,
      `${tenantId}|${stateId}|1|${status}|${inputDigest}|${payloadJson}`
    );

    const state: CrmLeadQualificationState = {
      id: stateId,
      tenantId,
      idempotencyKey: parsed.idempotencyKey,
      version: 1,
      status,
      qualificationTier: scored.tier,
      leadScore: scored.score,
      crmProvider: parsed.crmProvider,
      crmMatchedOwnerId: enrichment.matchedOwnerId,
      cacheHit,
      fallbackUsed: enrichment.fallbackUsed,
      measuredLatencyMs: enrichment.measuredLatencyMs,
      inputDigest,
      payloadJson,
      auditChecksum,
      eventType: "com.meridian.r18.crm_synced_instant_lead_qualification.v1",
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const persisted = await this.repository.insert(state, parsed.lead.crmAccountId ?? `crm-${stateId}`);
    emit("persisted", cacheHit, enrichment.fallbackUsed);

    return { state: persisted, deduplicated: false, frames };
  }

  async getState(tenantId: string, id: string): Promise<CrmLeadQualificationState | null> {
    return this.repository.findById(tenantId, id);
  }

  async listStates(tenantId: string): Promise<CrmLeadQualificationState[]> {
    return this.repository.listByTenant(tenantId);
  }

  async updateState(
    tenantId: string,
    id: string,
    rawUpdate: unknown
  ): Promise<CrmLeadQualificationState | null> {
    const parsed: CrmLeadQualificationUpdate = CrmLeadQualificationUpdateSchema.parse(rawUpdate);
    const updatedAt = new Date().toISOString();
    const auditChecksum = computeAuditChecksum(
      this.auditSecret,
      `${tenantId}|${id}|${parsed.expectedVersion + 1}|${parsed.status}|${parsed.note ?? ""}`
    );
    return this.repository.updateStatus({
      tenantId,
      id,
      expectedVersion: parsed.expectedVersion,
      status: parsed.status,
      auditChecksum,
      updatedAt,
    });
  }

  async deleteState(tenantId: string, id: string): Promise<boolean> {
    return this.repository.deleteCascade(tenantId, id);
  }
}

export { CrmLeadQualificationService, computeInputDigest, scoreLeadDeterministic };
