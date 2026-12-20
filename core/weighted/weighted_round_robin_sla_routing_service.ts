import { createHmac, randomUUID } from "node:crypto";
import type { WeightedRoutingPoolAdapter } from "./weighted_round_robin_sla_routing_adapter";
import type { WeightedRoutingRepository } from "./weighted_round_robin_sla_routing_repository";
import {
  type RoutingDagStage,
  type WeightedRoutingRequest,
  WeightedRoutingRequestSchema,
  type WeightedRoutingState,
  type WeightedRoutingStatus,
  type WeightedRoutingStreamEvent,
  type WeightedRoutingUpdate,
  WeightedRoutingUpdateSchema,
} from "./weighted_round_robin_sla_routing_schema";

class RoutingDagCycleError extends Error {
  readonly statusCode = 400;

  constructor(cycleStageId: string) {
    super(`Cyclic dependency detected in routing DAG at stage "${cycleStageId}"`);
    this.name = "RoutingDagCycleError";
  }
}

function compileRoutingDag(stages: readonly RoutingDagStage[]): string[] {
  const byId = new Map<string, RoutingDagStage>();
  for (const stage of stages) {
    byId.set(stage.stageId, stage);
  }

  const state = new Map<string, "visiting" | "visited">();
  const ordered: string[] = [];

  function visit(stageId: string): void {
    const current = state.get(stageId);
    if (current === "visiting") {
      throw new RoutingDagCycleError(stageId);
    }
    if (current === "visited") {
      return;
    }
    state.set(stageId, "visiting");
    const node = byId.get(stageId);
    if (node) {
      for (const dep of node.dependsOn) {
        if (byId.has(dep)) {
          visit(dep);
        }
      }
    }
    state.set(stageId, "visited");
    ordered.push(stageId);
  }

  const sortedRoots = [...stages].sort(
    (a, b) => b.priority - a.priority || a.stageId.localeCompare(b.stageId)
  );
  for (const stage of sortedRoots) {
    visit(stage.stageId);
  }

  return ordered;
}

function computeAuditChecksum(secret: string, canonicalPayload: string): string {
  return createHmac("sha256", secret).update(canonicalPayload).digest("hex");
}

class WeightedRoutingService {
  private readonly repository: WeightedRoutingRepository;
  private readonly adapter: WeightedRoutingPoolAdapter;
  private readonly auditSecret: string;

  constructor(params: {
    repository: WeightedRoutingRepository;
    adapter: WeightedRoutingPoolAdapter;
    auditSecret: string;
  }) {
    this.repository = params.repository;
    this.adapter = params.adapter;
    this.auditSecret = params.auditSecret;
  }

  async executeRouting(
    tenantId: string,
    rawInput: unknown
  ): Promise<{ state: WeightedRoutingState; deduplicated: boolean; events: WeightedRoutingStreamEvent[] }> {
    const parsed: WeightedRoutingRequest = WeightedRoutingRequestSchema.parse(rawInput);

    const existing = await this.repository.findByIdempotencyKey(tenantId, parsed.idempotencyKey);
    if (existing) {
      return { state: existing, deduplicated: true, events: [] };
    }

    const stateId = randomUUID();
    const events: WeightedRoutingStreamEvent[] = [];
    const pushEvent = (stage: WeightedRoutingStreamEvent["stage"], fallbackUsed: boolean): void => {
      events.push({
        sequence: events.length + 1,
        stage,
        tenantId,
        stateId,
        timestamp: new Date().toISOString(),
        fallbackUsed,
      });
    };

    pushEvent("validated", false);
    const orderedStageIds = compileRoutingDag(parsed.stages);
    pushEvent("dag_compiled", false);

    const poolResult = this.adapter.evaluatePool(tenantId, parsed.candidates, parsed.slaDeadlineMs);
    pushEvent("pool_evaluated", poolResult.fallbackUsed);

    const selected = poolResult.eligibleCandidates[0] ?? null;
    let status: WeightedRoutingStatus = "SLA_BREACHED";
    if (selected && poolResult.fallbackUsed) {
      status = "DEGRADED_FALLBACK";
    } else if (selected) {
      status = "ROUTED";
    }

    const nowIso = new Date().toISOString();
    const payloadJson = JSON.stringify({
      queueName: parsed.queueName,
      orderedStageIds,
      selectedHostId: selected?.hostId ?? null,
      candidateCount: parsed.candidates.length,
    });
    const auditChecksum = computeAuditChecksum(
      this.auditSecret,
      `${tenantId}|${stateId}|1|${status}|${payloadJson}`
    );

    const state: WeightedRoutingState = {
      id: stateId,
      tenantId,
      idempotencyKey: parsed.idempotencyKey,
      version: 1,
      status,
      selectedHostId: selected?.hostId ?? null,
      orderedStageIds,
      slaDeadlineMs: parsed.slaDeadlineMs,
      measuredLatencyMs: poolResult.measuredLatencyMs,
      fallbackUsed: poolResult.fallbackUsed,
      payloadJson,
      auditChecksum,
      eventType: "com.meridian.r18.weighted_round_robin_sla_routing.v1",
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const persisted = await this.repository.insert(
      state,
      parsed.candidates.map((c) => c.hostId)
    );
    pushEvent("persisted", poolResult.fallbackUsed);

    return { state: persisted, deduplicated: false, events };
  }

  async getState(tenantId: string, id: string): Promise<WeightedRoutingState | null> {
    return this.repository.findById(tenantId, id);
  }

  async listStates(tenantId: string): Promise<WeightedRoutingState[]> {
    return this.repository.listByTenant(tenantId);
  }

  async transitionState(
    tenantId: string,
    id: string,
    rawUpdate: unknown
  ): Promise<WeightedRoutingState | null> {
    const parsed: WeightedRoutingUpdate = WeightedRoutingUpdateSchema.parse(rawUpdate);
    const updatedAt = new Date().toISOString();
    const checksum = computeAuditChecksum(
      this.auditSecret,
      `${tenantId}|${id}|${parsed.expectedVersion + 1}|${parsed.status}|${parsed.reason ?? ""}`
    );
    return this.repository.updateStatus({
      tenantId,
      id,
      expectedVersion: parsed.expectedVersion,
      status: parsed.status,
      auditChecksum: checksum,
      updatedAt,
    });
  }

  async deleteState(tenantId: string, id: string): Promise<boolean> {
    return this.repository.deleteCascade(tenantId, id);
  }
}

export { RoutingDagCycleError, WeightedRoutingService, compileRoutingDag };
