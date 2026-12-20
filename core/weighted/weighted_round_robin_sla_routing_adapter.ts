import { performance } from "node:perf_hooks";
import type { WeightedHostCandidate } from "./weighted_round_robin_sla_routing_schema";

interface PoolEvaluationResult {
  eligibleCandidates: WeightedHostCandidate[];
  fallbackUsed: boolean;
  measuredLatencyMs: number;
}

/**
 * Cal.com internal routing pool adapter with per-tenant degraded-mode isolation
 * and <500ms deterministic fallback when live pools are unavailable.
 */
class WeightedRoutingPoolAdapter {
  private readonly degradedTenants = new Set<string>();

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

  evaluatePool(
    tenantId: string,
    candidates: readonly WeightedHostCandidate[],
    slaDeadlineMs: number
  ): PoolEvaluationResult {
    const startMs = performance.now();

    if (this.degradedTenants.has(tenantId)) {
      // Deterministic SES-2 fallback: pick available hosts by static weight order regardless of live response probes
      const fallbackEligible = candidates
        .filter((c) => c.activeLoad < c.maxCapacity)
        .sort((a, b) => b.weight - a.weight || a.hostId.localeCompare(b.hostId));
      return {
        eligibleCandidates: fallbackEligible,
        fallbackUsed: true,
        measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
      };
    }

    const healthyWithinSla = candidates
      .filter((c) => c.healthy && c.activeLoad < c.maxCapacity && c.avgResponseMs <= slaDeadlineMs)
      .sort((a, b) => {
        const scoreA = a.weight / (a.activeLoad + 1);
        const scoreB = b.weight / (b.activeLoad + 1);
        if (scoreB !== scoreA) {
          return scoreB - scoreA;
        }
        return a.hostId.localeCompare(b.hostId);
      });

    return {
      eligibleCandidates: healthyWithinSla,
      fallbackUsed: false,
      measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
    };
  }
}

export { WeightedRoutingPoolAdapter };
export type { PoolEvaluationResult };
