import { performance } from "node:perf_hooks";
import type { PanelHostInput, TimeSlotWindow } from "./multi_host_collective_panel_booking_schema";

interface HostAvailabilityFetchRequest {
  tenantId: string;
  windowStartIso: string;
  windowEndIso: string;
  hosts: readonly PanelHostInput[];
}

interface HostAvailabilityPoolResult {
  availabilityByHostId: ReadonlyMap<string, readonly TimeSlotWindow[]>;
  degradedMode: boolean;
  source: "LIVE_POOL" | "SES2_DETERMINISTIC_FALLBACK";
  fallbackReason: string | null;
  latencyMs: number;
}

interface MultiHostAvailabilityAdapter {
  fetchHostAvailability(request: HostAvailabilityFetchRequest): Promise<HostAvailabilityPoolResult>;
  markTenantDegraded(tenantId: string): void;
  clearTenantDegraded(tenantId: string): void;
  isTenantDegraded(tenantId: string): boolean;
  seedLocalCache(tenantId: string, hostId: string, slots: readonly TimeSlotWindow[]): void;
}

type LivePoolFetcher = (
  request: HostAvailabilityFetchRequest
) => Promise<ReadonlyMap<string, readonly TimeSlotWindow[]>>;

interface CalComAdapterOptions {
  liveFetcher?: LivePoolFetcher;
  poolTimeoutMs?: number;
}

function normalizeAndClipSlots(
  slots: readonly TimeSlotWindow[],
  windowStartMs: number,
  windowEndMs: number
): TimeSlotWindow[] {
  const clipped: Array<{ startMs: number; endMs: number }> = [];
  for (const slot of slots) {
    const startMs = Math.max(windowStartMs, Date.parse(slot.startIso));
    const endMs = Math.min(windowEndMs, Date.parse(slot.endIso));
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
      clipped.push({ startMs, endMs });
    }
  }
  clipped.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);

  const merged: Array<{ startMs: number; endMs: number }> = [];
  for (const interval of clipped) {
    const prev = merged[merged.length - 1];
    if (!prev || interval.startMs > prev.endMs) {
      merged.push({ ...interval });
    } else if (interval.endMs > prev.endMs) {
      prev.endMs = interval.endMs;
    }
  }

  return merged.map((interval) => ({
    startIso: new Date(interval.startMs).toISOString(),
    endIso: new Date(interval.endMs).toISOString(),
  }));
}

function defaultLivePoolFetcher(
  request: HostAvailabilityFetchRequest
): Promise<ReadonlyMap<string, readonly TimeSlotWindow[]>> {
  const result = new Map<string, readonly TimeSlotWindow[]>();
  const windowStartMs = Date.parse(request.windowStartIso);
  const windowEndMs = Date.parse(request.windowEndIso);
  for (const host of request.hosts) {
    const rawSlots = host.availableSlots ?? [
      { startIso: request.windowStartIso, endIso: request.windowEndIso },
    ];
    result.set(host.hostId, normalizeAndClipSlots(rawSlots, windowStartMs, windowEndMs));
  }
  return Promise.resolve(result);
}

class CalComMultiHostAvailabilityAdapter implements MultiHostAvailabilityAdapter {
  private readonly degradedTenants = new Set<string>();
  private readonly localCacheByTenant = new Map<string, Map<string, readonly TimeSlotWindow[]>>();
  private readonly liveFetcher: LivePoolFetcher;
  private readonly poolTimeoutMs: number;

  constructor(options: CalComAdapterOptions = {}) {
    this.liveFetcher = options.liveFetcher ?? defaultLivePoolFetcher;
    this.poolTimeoutMs = Math.max(50, Math.min(450, options.poolTimeoutMs ?? 300));
  }

  markTenantDegraded(tenantId: string): void {
    this.degradedTenants.add(tenantId);
  }

  clearTenantDegraded(tenantId: string): void {
    this.degradedTenants.delete(tenantId);
  }

  isTenantDegraded(tenantId: string): boolean {
    return this.degradedTenants.has(tenantId);
  }

  seedLocalCache(tenantId: string, hostId: string, slots: readonly TimeSlotWindow[]): void {
    let tenantMap = this.localCacheByTenant.get(tenantId);
    if (!tenantMap) {
      tenantMap = new Map<string, readonly TimeSlotWindow[]>();
      this.localCacheByTenant.set(tenantId, tenantMap);
    }
    tenantMap.set(hostId, structuredClone(slots));
  }

  private resolveDeterministicFallback(
    request: HostAvailabilityFetchRequest,
    reason: string,
    startedAtMs: number
  ): HostAvailabilityPoolResult {
    const windowStartMs = Date.parse(request.windowStartIso);
    const windowEndMs = Date.parse(request.windowEndIso);
    const tenantCache = this.localCacheByTenant.get(request.tenantId);
    const availabilityByHostId = new Map<string, readonly TimeSlotWindow[]>();

    for (const host of request.hosts) {
      const cached = tenantCache?.get(host.hostId);
      const sourceSlots = cached ??
        host.availableSlots ?? [{ startIso: request.windowStartIso, endIso: request.windowEndIso }];
      availabilityByHostId.set(host.hostId, normalizeAndClipSlots(sourceSlots, windowStartMs, windowEndMs));
    }

    const latencyMs = Number((performance.now() - startedAtMs).toFixed(3));
    return {
      availabilityByHostId,
      degradedMode: true,
      source: "SES2_DETERMINISTIC_FALLBACK",
      fallbackReason: reason,
      latencyMs,
    };
  }

  async fetchHostAvailability(request: HostAvailabilityFetchRequest): Promise<HostAvailabilityPoolResult> {
    const startedAtMs = performance.now();

    if (this.degradedTenants.has(request.tenantId)) {
      return this.resolveDeterministicFallback(
        request,
        "[SES-2] Tenant marked in degraded Cal.com pool mode; serving deterministic local cache intersection",
        startedAtMs
      );
    }

    const windowStartMs = Date.parse(request.windowStartIso);
    const windowEndMs = Date.parse(request.windowEndIso);

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(() => {
          reject(new Error(`Cal.com availability pool timed out after ${this.poolTimeoutMs}ms`));
        }, this.poolTimeoutMs);
      });

      const liveMap = await Promise.race([this.liveFetcher(request), timeoutPromise]);
      const normalized = new Map<string, readonly TimeSlotWindow[]>();

      for (const host of request.hosts) {
        const raw = liveMap.get(host.hostId) ?? host.availableSlots ?? [];
        const clipped = normalizeAndClipSlots(raw, windowStartMs, windowEndMs);
        normalized.set(host.hostId, clipped);
        this.seedLocalCache(request.tenantId, host.hostId, clipped);
      }

      const latencyMs = Number((performance.now() - startedAtMs).toFixed(3));
      return {
        availabilityByHostId: normalized,
        degradedMode: false,
        source: "LIVE_POOL",
        fallbackReason: null,
        latencyMs,
      };
    } catch (error) {
      this.markTenantDegraded(request.tenantId);
      const message = error instanceof Error ? error.message : "Unknown Cal.com pool error";
      return this.resolveDeterministicFallback(
        request,
        `[SES-2] Cal.com pool degraded (${message}); serving deterministic local cache intersection`,
        startedAtMs
      );
    } finally {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle);
      }
    }
  }
}

export { CalComMultiHostAvailabilityAdapter, normalizeAndClipSlots };
export type {
  CalComAdapterOptions,
  HostAvailabilityFetchRequest,
  HostAvailabilityPoolResult,
  LivePoolFetcher,
  MultiHostAvailabilityAdapter,
};
