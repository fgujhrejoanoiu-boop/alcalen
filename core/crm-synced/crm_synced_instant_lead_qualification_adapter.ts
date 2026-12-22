import { performance } from "node:perf_hooks";
import type { CrmProvider, LeadRecordInput } from "./crm_synced_instant_lead_qualification_schema";

interface CrmEnrichmentResult {
  matchedOwnerId: string | null;
  accountBoost: number;
  fallbackUsed: boolean;
  measuredLatencyMs: number;
}

/**
 * CRM enrichment pool adapter with per-tenant degraded-mode isolation and
 * bounded deterministic local cache fallback (<500ms).
 */
class CrmLeadSyncAdapter {
  private readonly degradedTenants = new Set<string>();
  private readonly accountOwners = new Map<string, string>();

  setTenantDegraded(tenantId: string, degraded: boolean): void {
    if (degraded) {
      this.degradedTenants.add(tenantId);
    } else {
      this.degradedTenants.delete(tenantId);
    }
  }

  isTenantDegraded(tenantId: string): boolean {
    return this.degradedTenants.has(tenantId);
  }

  registerAccountOwner(tenantId: string, domain: string, ownerId: string): void {
    this.accountOwners.set(`${tenantId}::${domain.toLowerCase()}`, ownerId);
  }

  enrichLead(tenantId: string, _provider: CrmProvider, lead: LeadRecordInput): CrmEnrichmentResult {
    const startMs = performance.now();
    const ownerKey = `${tenantId}::${lead.companyDomain.toLowerCase()}`;

    if (this.degradedTenants.has(tenantId)) {
      return {
        matchedOwnerId: this.accountOwners.get(ownerKey) ?? null,
        accountBoost: 0,
        fallbackUsed: true,
        measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
      };
    }

    const matchedOwnerId = this.accountOwners.get(ownerKey) ?? null;
    const accountBoost = matchedOwnerId ? 15 : 0;

    return {
      matchedOwnerId,
      accountBoost,
      fallbackUsed: false,
      measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
    };
  }
}

export { CrmLeadSyncAdapter };
export type { CrmEnrichmentResult };
