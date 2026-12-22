import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { MultiHostAvailabilityAdapter } from "./multi_host_collective_panel_booking_adapter";
import type { MultiHostPanelRepository } from "./multi_host_collective_panel_booking_repository";
import type {
  AppliedDeltaRecord,
  CollectiveSlot,
  MultiHostDelta,
  MultiHostPanelPayload,
  MultiHostPanelRequest,
  MultiHostPanelState,
  MultiHostStreamEvent,
  PanelHostInput,
  TimeSlotWindow,
  VectorClock,
} from "./multi_host_collective_panel_booking_schema";
import {
  MultiHostDeltaSchema,
  MultiHostPanelRequestSchema,
} from "./multi_host_collective_panel_booking_schema";

const MULTI_HOST_PANEL_EVENT_TYPE = "com.meridian.r18.multi_host_collective_panel_booking.v1" as const;

const DEFAULT_SNAPSHOT_COMPACTION_THRESHOLD = 8;

interface MultiHostServiceOptions {
  repository: MultiHostPanelRepository;
  adapter: MultiHostAvailabilityAdapter;
  auditSigningSecret?: string;
  compactionThreshold?: number;
  now?: () => Date;
}

interface IntervalMs {
  startMs: number;
  endMs: number;
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sortedKeys = Object.keys(record).sort();
    const out: Record<string, unknown> = {};
    for (const key of sortedKeys) {
      out[key] = canonicalizeValue(record[key]);
    }
    return out;
  }
  return value;
}

function computeAuditChecksum(
  input: {
    id: string;
    tenantId: string;
    idempotencyKey: string;
    version: number;
    lamportClock: number;
    status: MultiHostPanelState["status"];
    payload: MultiHostPanelPayload;
  },
  signingSecret?: string
): string {
  const canonicalJson = JSON.stringify(canonicalizeValue(input));
  if (signingSecret && signingSecret.length > 0) {
    return createHmac("sha256", signingSecret).update(canonicalJson).digest("hex");
  }
  return createHash("sha256").update(canonicalJson).digest("hex");
}

function mergeVectorClocks(localClock: VectorClock, remoteClock: VectorClock): VectorClock {
  const keys = new Set<string>([...Object.keys(localClock), ...Object.keys(remoteClock)]);
  const merged: VectorClock = {};
  for (const key of [...keys].sort()) {
    const localVal = localClock[key] ?? 0;
    const remoteVal = remoteClock[key] ?? 0;
    merged[key] = Math.max(localVal, remoteVal);
  }
  return merged;
}

function advanceLamportClock(localClock: number, remoteClock: number): number {
  return Math.max(localClock, remoteClock) + 1;
}

function toIntervalsMs(slots: readonly TimeSlotWindow[]): IntervalMs[] {
  return slots
    .map((slot) => ({
      startMs: Date.parse(slot.startIso),
      endMs: Date.parse(slot.endIso),
    }))
    .filter((interval) => Number.isFinite(interval.startMs) && interval.endMs > interval.startMs)
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
}

function intersectTwoIntervalLists(a: readonly IntervalMs[], b: readonly IntervalMs[]): IntervalMs[] {
  const result: IntervalMs[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const left = a[i];
    const right = b[j];
    if (!left || !right) {
      break;
    }
    const startMs = Math.max(left.startMs, right.startMs);
    const endMs = Math.min(left.endMs, right.endMs);
    if (endMs > startMs) {
      result.push({ startMs, endMs });
    }
    if (left.endMs < right.endMs) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return result;
}

function computeCollectiveSlotIntersection(params: {
  hosts: readonly PanelHostInput[];
  availabilityByHostId: ReadonlyMap<string, readonly TimeSlotWindow[]>;
  slotDurationMinutes: number;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  source: "LIVE_POOL" | "SES2_DETERMINISTIC_FALLBACK";
}): CollectiveSlot[] {
  const requiredHosts = params.hosts
    .filter((host) => host.required)
    .sort((a, b) => a.hostId.localeCompare(b.hostId));
  const optionalHosts = params.hosts
    .filter((host) => !host.required)
    .sort((a, b) => a.hostId.localeCompare(b.hostId));

  if (requiredHosts.length === 0) {
    return [];
  }

  let intersection: IntervalMs[] | null = null;
  for (const host of requiredHosts) {
    const hostSlots = params.availabilityByHostId.get(host.hostId) ?? [];
    const intervals = toIntervalsMs(hostSlots);
    if (intersection === null) {
      intersection = intervals;
    } else {
      intersection = intersectTwoIntervalLists(intersection, intervals);
    }
    if (intersection.length === 0) {
      return [];
    }
  }

  const slotDurationMs = params.slotDurationMinutes * 60_000;
  const bufferBeforeMs = params.bufferBeforeMinutes * 60_000;
  const bufferAfterMs = params.bufferAfterMinutes * 60_000;
  const requiredBlockMs = bufferBeforeMs + slotDurationMs + bufferAfterMs;

  const optionalIntervalsByHost = new Map<string, IntervalMs[]>();
  for (const optHost of optionalHosts) {
    optionalIntervalsByHost.set(
      optHost.hostId,
      toIntervalsMs(params.availabilityByHostId.get(optHost.hostId) ?? [])
    );
  }

  const requiredHostIds = requiredHosts.map((host) => host.hostId);
  const collectiveSlots: CollectiveSlot[] = [];

  for (const commonWindow of intersection ?? []) {
    let cursor = commonWindow.startMs;
    while (cursor + requiredBlockMs <= commonWindow.endMs) {
      const slotStartMs = cursor + bufferBeforeMs;
      const slotEndMs = slotStartMs + slotDurationMs;

      const availableOptionalIds: string[] = [];
      for (const optHost of optionalHosts) {
        const optIntervals = optionalIntervalsByHost.get(optHost.hostId) ?? [];
        const covered = optIntervals.some(
          (interval) => interval.startMs <= cursor && interval.endMs >= slotEndMs + bufferAfterMs
        );
        if (covered) {
          availableOptionalIds.push(optHost.hostId);
        }
      }

      collectiveSlots.push({
        startIso: new Date(slotStartMs).toISOString(),
        endIso: new Date(slotEndMs).toISOString(),
        requiredHostIds: [...requiredHostIds],
        optionalHostIds: availableOptionalIds,
        source: params.source,
      });

      cursor += slotDurationMs;
    }
  }

  return collectiveSlots;
}

class MultiHostCollectivePanelBookingService {
  private readonly repository: MultiHostPanelRepository;
  private readonly adapter: MultiHostAvailabilityAdapter;
  private readonly auditSigningSecret?: string;
  private readonly compactionThreshold: number;
  private readonly now: () => Date;

  constructor(options: MultiHostServiceOptions) {
    this.repository = options.repository;
    this.adapter = options.adapter;
    this.auditSigningSecret = options.auditSigningSecret;
    this.compactionThreshold = Math.max(
      2,
      options.compactionThreshold ?? DEFAULT_SNAPSHOT_COMPACTION_THRESHOLD
    );
    this.now = options.now ?? ((): Date => new Date());
  }

  // biome-ignore lint/complexity/noExcessiveLinesPerFunction: transactional multi-stage handler kept cohesive for linear auditability
  async createOrReplayPanel(
    tenantId: string,
    idempotencyKey: string,
    rawInput: unknown
  ): Promise<{ state: MultiHostPanelState; created: boolean; events: MultiHostStreamEvent[] }> {
    const parsed: MultiHostPanelRequest = MultiHostPanelRequestSchema.parse(rawInput);

    const existing = await this.repository.findByIdempotencyKey(tenantId, idempotencyKey);
    if (existing) {
      return {
        state: existing,
        created: false,
        events: [
          {
            eventType: MULTI_HOST_PANEL_EVENT_TYPE,
            stage: "COMMITTED",
            stateId: existing.id,
            tenantId: existing.tenantId,
            version: existing.version,
            lamportClock: existing.lamportClock,
            progressPercent: 100,
            degradedMode: existing.payload.degradedMode,
            slotCount: existing.payload.collectiveSlots.length,
            auditChecksum: existing.auditChecksum,
            emittedAtIso: this.now().toISOString(),
          },
        ],
      };
    }

    const stateId = randomUUID();
    const events: MultiHostStreamEvent[] = [];
    const nowIso = this.now().toISOString();

    const nextLamport = advanceLamportClock(0, parsed.lamportClock);
    const mergedVectorClock = mergeVectorClocks({}, parsed.vectorClock);
    for (const host of parsed.hosts) {
      mergedVectorClock[host.hostId] = Math.max(mergedVectorClock[host.hostId] ?? 0, nextLamport);
    }

    events.push({
      eventType: MULTI_HOST_PANEL_EVENT_TYPE,
      stage: "VALIDATED",
      stateId,
      tenantId,
      version: 1,
      lamportClock: nextLamport,
      progressPercent: 20,
      degradedMode: false,
      slotCount: 0,
      emittedAtIso: nowIso,
    });

    const poolResult = await this.adapter.fetchHostAvailability({
      tenantId,
      windowStartIso: parsed.windowStartIso,
      windowEndIso: parsed.windowEndIso,
      hosts: parsed.hosts,
    });

    events.push({
      eventType: MULTI_HOST_PANEL_EVENT_TYPE,
      stage: "POOL_FETCHED",
      stateId,
      tenantId,
      version: 1,
      lamportClock: nextLamport,
      progressPercent: 55,
      degradedMode: poolResult.degradedMode,
      slotCount: 0,
      emittedAtIso: this.now().toISOString(),
    });

    const collectiveSlots = computeCollectiveSlotIntersection({
      hosts: parsed.hosts,
      availabilityByHostId: poolResult.availabilityByHostId,
      slotDurationMinutes: parsed.slotDurationMinutes,
      bufferBeforeMinutes: parsed.bufferBeforeMinutes,
      bufferAfterMinutes: parsed.bufferAfterMinutes,
      source: poolResult.source,
    });

    events.push({
      eventType: MULTI_HOST_PANEL_EVENT_TYPE,
      stage: "INTERSECTION_COMPUTED",
      stateId,
      tenantId,
      version: 1,
      lamportClock: nextLamport,
      progressPercent: 80,
      degradedMode: poolResult.degradedMode,
      slotCount: collectiveSlots.length,
      emittedAtIso: this.now().toISOString(),
    });

    const sortedHosts = [...parsed.hosts].sort((a, b) => a.hostId.localeCompare(b.hostId));
    const status: MultiHostPanelState["status"] = poolResult.degradedMode
      ? "DEGRADED_FALLBACK"
      : "SYNCHRONIZED";

    const payload: MultiHostPanelPayload = {
      schemaVersion: "internal.core.v1",
      panelName: parsed.panelName,
      eventTypeSlug: parsed.eventTypeSlug,
      windowStartIso: parsed.windowStartIso,
      windowEndIso: parsed.windowEndIso,
      slotDurationMinutes: parsed.slotDurationMinutes,
      bufferBeforeMinutes: parsed.bufferBeforeMinutes,
      bufferAfterMinutes: parsed.bufferAfterMinutes,
      hosts: sortedHosts,
      collectiveSlots,
      vectorClock: mergedVectorClock,
      degradedMode: poolResult.degradedMode,
      fallbackReason: poolResult.fallbackReason,
      adapterLatencyMs: poolResult.latencyMs,
      compactedDeltaCount: 0,
      lastSnapshotCompactedAtIso: null,
      recentDeltas: [],
    };

    const auditChecksum = computeAuditChecksum(
      {
        id: stateId,
        tenantId,
        idempotencyKey,
        version: 1,
        lamportClock: nextLamport,
        status,
        payload,
      },
      this.auditSigningSecret
    );

    const candidateState: MultiHostPanelState = {
      id: stateId,
      tenantId,
      idempotencyKey,
      version: 1,
      lamportClock: nextLamport,
      status,
      payload,
      auditChecksum,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const saved = await this.repository.createWithIdempotency(candidateState);
    events.push({
      eventType: MULTI_HOST_PANEL_EVENT_TYPE,
      stage: "COMMITTED",
      stateId: saved.state.id,
      tenantId: saved.state.tenantId,
      version: saved.state.version,
      lamportClock: saved.state.lamportClock,
      progressPercent: 100,
      degradedMode: saved.state.payload.degradedMode,
      slotCount: saved.state.payload.collectiveSlots.length,
      auditChecksum: saved.state.auditChecksum,
      emittedAtIso: this.now().toISOString(),
    });

    return { state: saved.state, created: saved.created, events };
  }

  // biome-ignore lint/complexity/noExcessiveLinesPerFunction: transactional delta reconciliation kept cohesive for linear auditability
  async applyDelta(
    tenantId: string,
    rawDelta: unknown
  ): Promise<{ state: MultiHostPanelState; events: MultiHostStreamEvent[] }> {
    const delta: MultiHostDelta = MultiHostDeltaSchema.parse(rawDelta);
    const current = await this.repository.findById(tenantId, delta.id);
    if (!current) {
      throw new Error(`Panel state ${delta.id} not found for tenant ${tenantId}`);
    }

    const alreadyApplied = current.payload.recentDeltas.some((record) => record.deltaId === delta.deltaId);
    if (alreadyApplied) {
      return {
        state: current,
        events: [
          {
            eventType: MULTI_HOST_PANEL_EVENT_TYPE,
            stage: "COMMITTED",
            stateId: current.id,
            tenantId: current.tenantId,
            version: current.version,
            lamportClock: current.lamportClock,
            progressPercent: 100,
            degradedMode: current.payload.degradedMode,
            slotCount: current.payload.collectiveSlots.length,
            auditChecksum: current.auditChecksum,
            emittedAtIso: this.now().toISOString(),
          },
        ],
      };
    }

    const nextLamport = advanceLamportClock(current.lamportClock, delta.lamportClock);
    const mergedVectorClock = mergeVectorClocks(current.payload.vectorClock, delta.vectorClock);
    mergedVectorClock[delta.originNodeId] = Math.max(mergedVectorClock[delta.originNodeId] ?? 0, nextLamport);

    const nextHostsMap = new Map<string, PanelHostInput>();
    for (const host of current.payload.hosts) {
      nextHostsMap.set(host.hostId, structuredClone(host));
    }

    let nextWindowStartIso = current.payload.windowStartIso;
    let nextWindowEndIso = current.payload.windowEndIso;
    let nextSlotDurationMinutes = current.payload.slotDurationMinutes;

    if (delta.operation === "UPSERT_HOST_AVAILABILITY" || delta.operation === "ADD_HOST") {
      if (delta.host) {
        nextHostsMap.set(delta.host.hostId, structuredClone(delta.host));
        mergedVectorClock[delta.host.hostId] = Math.max(
          mergedVectorClock[delta.host.hostId] ?? 0,
          nextLamport
        );
      }
    } else if (delta.operation === "REMOVE_HOST" && delta.removeHostId) {
      nextHostsMap.delete(delta.removeHostId);
    } else if (delta.operation === "UPDATE_WINDOW") {
      if (delta.windowStartIso) {
        nextWindowStartIso = delta.windowStartIso;
      }
      if (delta.windowEndIso) {
        nextWindowEndIso = delta.windowEndIso;
      }
      if (delta.slotDurationMinutes !== undefined) {
        nextSlotDurationMinutes = delta.slotDurationMinutes;
      }
    }

    const nextHosts = [...nextHostsMap.values()].sort((a, b) => a.hostId.localeCompare(b.hostId));
    if (!nextHosts.some((host) => host.required)) {
      throw new Error("Delta rejected: panel must retain at least one required host");
    }

    const poolResult = await this.adapter.fetchHostAvailability({
      tenantId,
      windowStartIso: nextWindowStartIso,
      windowEndIso: nextWindowEndIso,
      hosts: nextHosts,
    });

    const collectiveSlots = computeCollectiveSlotIntersection({
      hosts: nextHosts,
      availabilityByHostId: poolResult.availabilityByHostId,
      slotDurationMinutes: nextSlotDurationMinutes,
      bufferBeforeMinutes: current.payload.bufferBeforeMinutes,
      bufferAfterMinutes: current.payload.bufferAfterMinutes,
      source: poolResult.source,
    });

    const nowIso = this.now().toISOString();
    const newDeltaRecord: AppliedDeltaRecord = {
      deltaId: delta.deltaId,
      originNodeId: delta.originNodeId,
      lamportClock: nextLamport,
      operation: delta.operation,
      appliedAtIso: nowIso,
    };

    let recentDeltas = [...current.payload.recentDeltas, newDeltaRecord].sort(
      (a, b) => a.lamportClock - b.lamportClock || a.deltaId.localeCompare(b.deltaId)
    );
    let compactedDeltaCount = current.payload.compactedDeltaCount;
    let lastSnapshotCompactedAtIso = current.payload.lastSnapshotCompactedAtIso;
    let didCompact = false;

    if (delta.operation === "COMPACT_SNAPSHOT" || recentDeltas.length >= this.compactionThreshold) {
      compactedDeltaCount += recentDeltas.length;
      recentDeltas = recentDeltas.slice(-1);
      lastSnapshotCompactedAtIso = nowIso;
      didCompact = true;
    }

    const nextVersion = current.version + 1;
    const nextStatus: MultiHostPanelState["status"] = poolResult.degradedMode
      ? "DEGRADED_FALLBACK"
      : "SYNCHRONIZED";

    const nextPayload: MultiHostPanelPayload = {
      ...current.payload,
      windowStartIso: nextWindowStartIso,
      windowEndIso: nextWindowEndIso,
      slotDurationMinutes: nextSlotDurationMinutes,
      hosts: nextHosts,
      collectiveSlots,
      vectorClock: mergedVectorClock,
      degradedMode: poolResult.degradedMode,
      fallbackReason: poolResult.fallbackReason,
      adapterLatencyMs: poolResult.latencyMs,
      compactedDeltaCount,
      lastSnapshotCompactedAtIso,
      recentDeltas,
    };

    const auditChecksum = computeAuditChecksum(
      {
        id: current.id,
        tenantId: current.tenantId,
        idempotencyKey: current.idempotencyKey,
        version: nextVersion,
        lamportClock: nextLamport,
        status: nextStatus,
        payload: nextPayload,
      },
      this.auditSigningSecret
    );

    const updatedCandidate: MultiHostPanelState = {
      ...current,
      version: nextVersion,
      lamportClock: nextLamport,
      status: nextStatus,
      payload: nextPayload,
      auditChecksum,
      updatedAt: nowIso,
    };

    const persisted = await this.repository.updateOptimistic(updatedCandidate, delta.expectedVersion);

    const events: MultiHostStreamEvent[] = [
      {
        eventType: MULTI_HOST_PANEL_EVENT_TYPE,
        stage: "DELTA_RECONCILED",
        stateId: persisted.id,
        tenantId: persisted.tenantId,
        version: persisted.version,
        lamportClock: persisted.lamportClock,
        progressPercent: didCompact ? 70 : 85,
        degradedMode: persisted.payload.degradedMode,
        slotCount: persisted.payload.collectiveSlots.length,
        emittedAtIso: nowIso,
      },
    ];

    if (didCompact) {
      events.push({
        eventType: MULTI_HOST_PANEL_EVENT_TYPE,
        stage: "SNAPSHOT_COMPACTED",
        stateId: persisted.id,
        tenantId: persisted.tenantId,
        version: persisted.version,
        lamportClock: persisted.lamportClock,
        progressPercent: 90,
        degradedMode: persisted.payload.degradedMode,
        slotCount: persisted.payload.collectiveSlots.length,
        emittedAtIso: nowIso,
      });
    }

    events.push({
      eventType: MULTI_HOST_PANEL_EVENT_TYPE,
      stage: "COMMITTED",
      stateId: persisted.id,
      tenantId: persisted.tenantId,
      version: persisted.version,
      lamportClock: persisted.lamportClock,
      progressPercent: 100,
      degradedMode: persisted.payload.degradedMode,
      slotCount: persisted.payload.collectiveSlots.length,
      auditChecksum: persisted.auditChecksum,
      emittedAtIso: nowIso,
    });

    return { state: persisted, events };
  }

  async *streamReconciliationProgress(
    tenantId: string,
    idempotencyKey: string,
    rawInput: unknown
  ): AsyncGenerator<MultiHostStreamEvent, MultiHostPanelState, void> {
    const result = await this.createOrReplayPanel(tenantId, idempotencyKey, rawInput);
    for (const event of result.events) {
      yield event;
    }
    return result.state;
  }

  async getPanel(tenantId: string, id: string): Promise<MultiHostPanelState | null> {
    return this.repository.findById(tenantId, id);
  }

  async listPanels(tenantId: string, limit?: number): Promise<MultiHostPanelState[]> {
    return this.repository.listByTenant(tenantId, limit);
  }

  async deletePanel(tenantId: string, id: string): Promise<boolean> {
    return this.repository.deleteCascade(tenantId, id);
  }

  verifyAuditChecksum(state: MultiHostPanelState): boolean {
    const expected = computeAuditChecksum(
      {
        id: state.id,
        tenantId: state.tenantId,
        idempotencyKey: state.idempotencyKey,
        version: state.version,
        lamportClock: state.lamportClock,
        status: state.status,
        payload: state.payload,
      },
      this.auditSigningSecret
    );
    const actualBuf = Buffer.from(state.auditChecksum, "utf8");
    const expectedBuf = Buffer.from(expected, "utf8");
    if (actualBuf.length !== expectedBuf.length) {
      return false;
    }
    return timingSafeEqual(actualBuf, expectedBuf);
  }
}

export {
  DEFAULT_SNAPSHOT_COMPACTION_THRESHOLD,
  MULTI_HOST_PANEL_EVENT_TYPE,
  MultiHostCollectivePanelBookingService,
  advanceLamportClock,
  computeAuditChecksum,
  computeCollectiveSlotIntersection,
  mergeVectorClocks,
};

export type { MultiHostServiceOptions };
