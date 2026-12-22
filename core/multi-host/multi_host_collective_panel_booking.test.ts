import { describe, expect, it } from "vitest";
import type { AlcalenAuthConfig } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import {
  handleMultiHostPanelRequest,
  MULTI_HOST_PANEL_ROUTE,
} from "../../apps/api/v2/src/modules/alcalen/multi-host-collective-panel-booking.controller";
import { CalComMultiHostAvailabilityAdapter } from "./multi_host_collective_panel_booking_adapter";
import {
  OptimisticLockConflictError,
  SqlMultiHostPanelRepository,
} from "./multi_host_collective_panel_booking_repository";
import type { MultiHostPanelState } from "./multi_host_collective_panel_booking_schema";
import {
  MULTI_HOST_PANEL_EVENT_TYPE,
  MultiHostCollectivePanelBookingService,
} from "./multi_host_collective_panel_booking_service";

const SIGNING_SECRET = "alcalen-r18-f03-test-signing-secret-2026";
const AUDIT_SECRET = "alcalen-r18-f03-audit-hmac-secret-2026";

function buildAuthConfig(): AlcalenAuthConfig {
  return {
    signingSecret: SIGNING_SECRET,
  };
}

function buildValidPanelPayload() {
  return {
    schemaVersion: "internal.core.v1" as const,
    panelName: "Principal Engineer Architecture Panel",
    eventTypeSlug: "principal-arch-panel",
    windowStartIso: "2026-12-20T09:00:00.000Z",
    windowEndIso: "2026-12-20T17:00:00.000Z",
    slotDurationMinutes: 60,
    bufferBeforeMinutes: 0,
    bufferAfterMinutes: 0,
    lamportClock: 3,
    vectorClock: { "node-a": 3 },
    hosts: [
      {
        hostId: "host-alice",
        displayName: "Alice Chen",
        role: "LEAD" as const,
        required: true,
        timezone: "UTC",
        availableSlots: [{ startIso: "2026-12-20T10:00:00.000Z", endIso: "2026-12-20T13:00:00.000Z" }],
      },
      {
        hostId: "host-bob",
        displayName: "Bob Patel",
        role: "INTERVIEWER" as const,
        required: true,
        timezone: "UTC",
        availableSlots: [{ startIso: "2026-12-20T11:00:00.000Z", endIso: "2026-12-20T14:00:00.000Z" }],
      },
      {
        hostId: "host-carol",
        displayName: "Carol Diaz",
        role: "OBSERVER" as const,
        required: false,
        timezone: "UTC",
        availableSlots: [{ startIso: "2026-12-20T11:00:00.000Z", endIso: "2026-12-20T12:00:00.000Z" }],
      },
    ],
  };
}

describe("R18-F03 Multi-Host Collective & Panel Booking", () => {
  it("computes collective slot intersection across required hosts and tracks optional hosts", async () => {
    const repository = new SqlMultiHostPanelRepository();
    const adapter = new CalComMultiHostAvailabilityAdapter();
    const service = new MultiHostCollectivePanelBookingService({
      repository,
      adapter,
      auditSigningSecret: AUDIT_SECRET,
    });

    const result = await service.createOrReplayPanel(
      "tenant-alpha",
      "idem-collective-001",
      buildValidPanelPayload()
    );

    expect(result.created).toBe(true);
    expect(result.state.version).toBe(1);
    expect(result.state.lamportClock).toBe(4);
    expect(result.state.status).toBe("SYNCHRONIZED");
    expect(result.state.payload.collectiveSlots).toHaveLength(2);
    expect(result.state.payload.collectiveSlots[0]).toMatchObject({
      startIso: "2026-12-20T11:00:00.000Z",
      endIso: "2026-12-20T12:00:00.000Z",
      requiredHostIds: ["host-alice", "host-bob"],
      optionalHostIds: ["host-carol"],
      source: "LIVE_POOL",
    });
    expect(result.state.payload.collectiveSlots[1]).toMatchObject({
      startIso: "2026-12-20T12:00:00.000Z",
      endIso: "2026-12-20T13:00:00.000Z",
      requiredHostIds: ["host-alice", "host-bob"],
      optionalHostIds: [],
      source: "LIVE_POOL",
    });

    const hosts = await repository.listPanelHosts("tenant-alpha", result.state.id);
    expect(hosts).toHaveLength(3);
  });

  it("reconciles Lamport/vector-clock deltas, compacts snapshots, and emits async progress events", async () => {
    const repository = new SqlMultiHostPanelRepository();
    const adapter = new CalComMultiHostAvailabilityAdapter();
    const service = new MultiHostCollectivePanelBookingService({
      repository,
      adapter,
      auditSigningSecret: AUDIT_SECRET,
      compactionThreshold: 2,
    });

    const stream = service.streamReconciliationProgress(
      "tenant-alpha",
      "idem-stream-001",
      buildValidPanelPayload()
    );
    const streamedStages: string[] = [];
    let next = await stream.next();
    while (!next.done) {
      expect(next.value.eventType).toBe(MULTI_HOST_PANEL_EVENT_TYPE);
      streamedStages.push(next.value.stage);
      next = await stream.next();
    }
    const createdState = next.value;
    expect(streamedStages).toEqual(["VALIDATED", "POOL_FETCHED", "INTERSECTION_COMPUTED", "COMMITTED"]);

    const delta1 = await service.applyDelta("tenant-alpha", {
      schemaVersion: "internal.core.v1",
      id: createdState.id,
      expectedVersion: 1,
      deltaId: "delta-001",
      originNodeId: "node-b",
      lamportClock: 7,
      vectorClock: { "node-b": 7 },
      operation: "UPSERT_HOST_AVAILABILITY",
      host: {
        hostId: "host-bob",
        displayName: "Bob Patel",
        role: "INTERVIEWER",
        required: true,
        timezone: "UTC",
        availableSlots: [{ startIso: "2026-12-20T12:00:00.000Z", endIso: "2026-12-20T14:00:00.000Z" }],
      },
    });

    expect(delta1.state.version).toBe(2);
    expect(delta1.state.lamportClock).toBe(8);
    expect(delta1.state.payload.vectorClock["node-b"]).toBe(8);
    expect(delta1.state.payload.collectiveSlots).toHaveLength(1);
    expect(delta1.state.payload.collectiveSlots[0]?.startIso).toBe("2026-12-20T12:00:00.000Z");

    const delta2 = await service.applyDelta("tenant-alpha", {
      schemaVersion: "internal.core.v1",
      id: createdState.id,
      expectedVersion: 2,
      deltaId: "delta-002",
      originNodeId: "node-c",
      lamportClock: 9,
      vectorClock: { "node-c": 9 },
      operation: "COMPACT_SNAPSHOT",
    });

    expect(delta2.state.version).toBe(3);
    expect(delta2.state.lamportClock).toBe(10);
    expect(delta2.state.payload.compactedDeltaCount).toBe(2);
    expect(delta2.state.payload.recentDeltas).toHaveLength(1);
    expect(delta2.state.payload.lastSnapshotCompactedAtIso).not.toBeNull();
    expect(delta2.events.some((event) => event.stage === "SNAPSHOT_COMPACTED")).toBe(true);
  });

  it("enforces Idempotency-Key deduplication replay and SHA-256 audit checksum verification", async () => {
    const repository = new SqlMultiHostPanelRepository();
    const adapter = new CalComMultiHostAvailabilityAdapter();
    const service = new MultiHostCollectivePanelBookingService({
      repository,
      adapter,
      auditSigningSecret: AUDIT_SECRET,
    });

    const first = await service.createOrReplayPanel(
      "tenant-alpha",
      "idem-replay-key-999",
      buildValidPanelPayload()
    );
    const replay = await service.createOrReplayPanel(
      "tenant-alpha",
      "idem-replay-key-999",
      buildValidPanelPayload()
    );

    expect(first.created).toBe(true);
    expect(replay.created).toBe(false);
    expect(replay.state.id).toBe(first.state.id);
    expect(replay.state.auditChecksum).toBe(first.state.auditChecksum);
    expect(service.verifyAuditChecksum(first.state)).toBe(true);

    const tampered: MultiHostPanelState = {
      ...first.state,
      payload: {
        ...first.state.payload,
        panelName: "Tampered Panel Name",
      },
    };
    expect(service.verifyAuditChecksum(tampered)).toBe(false);
  });

  it("isolates [SES-2] degraded fallback per tenant in <500ms without impacting healthy tenants", async () => {
    const repository = new SqlMultiHostPanelRepository();
    const adapter = new CalComMultiHostAvailabilityAdapter({
      liveFetcher: async (request) => {
        if (request.tenantId === "tenant-degraded") {
          throw new Error("Simulated Cal.com upstream 503");
        }
        const map = new Map<string, readonly { startIso: string; endIso: string }[]>();
        for (const host of request.hosts) {
          map.set(host.hostId, host.availableSlots ?? []);
        }
        return map;
      },
    });

    adapter.seedLocalCache("tenant-degraded", "host-alice", [
      { startIso: "2026-12-20T10:00:00.000Z", endIso: "2026-12-20T12:00:00.000Z" },
    ]);
    adapter.seedLocalCache("tenant-degraded", "host-bob", [
      { startIso: "2026-12-20T11:00:00.000Z", endIso: "2026-12-20T13:00:00.000Z" },
    ]);

    const service = new MultiHostCollectivePanelBookingService({
      repository,
      adapter,
      auditSigningSecret: AUDIT_SECRET,
    });

    const degradedRes = await service.createOrReplayPanel(
      "tenant-degraded",
      "idem-degraded-001",
      buildValidPanelPayload()
    );
    expect(degradedRes.state.status).toBe("DEGRADED_FALLBACK");
    expect(degradedRes.state.payload.degradedMode).toBe(true);
    expect(degradedRes.state.payload.adapterLatencyMs).toBeLessThan(500);
    expect(degradedRes.state.payload.collectiveSlots).toHaveLength(1);
    expect(degradedRes.state.payload.collectiveSlots[0]?.source).toBe("SES2_DETERMINISTIC_FALLBACK");
    expect(adapter.isTenantDegraded("tenant-degraded")).toBe(true);
    expect(adapter.isTenantDegraded("tenant-healthy")).toBe(false);

    const healthyRes = await service.createOrReplayPanel(
      "tenant-healthy",
      "idem-healthy-001",
      buildValidPanelPayload()
    );
    expect(healthyRes.state.status).toBe("SYNCHRONIZED");
    expect(healthyRes.state.payload.degradedMode).toBe(false);
  });

  it("rejects 401 missing/spoofed headers, 403 cross-tenant IDOR & forbidden role, 400 invalid schema, and 409 lock conflict", async () => {
    const repository = new SqlMultiHostPanelRepository();
    const adapter = new CalComMultiHostAvailabilityAdapter();
    const service = new MultiHostCollectivePanelBookingService({
      repository,
      adapter,
      auditSigningSecret: AUDIT_SECRET,
    });
    const authConfig = buildAuthConfig();

    const missingAuth = await handleMultiHostPanelRequest(
      {
        method: "GET",
        path: MULTI_HOST_PANEL_ROUTE,
        headers: {},
      },
      service,
      authConfig
    );
    expect(missingAuth.status).toBe(401);
    expect(missingAuth.headers["Cache-Control"]).toBe("no-store");

    const spoofedAuth = await handleMultiHostPanelRequest(
      {
        method: "POST",
        path: MULTI_HOST_PANEL_ROUTE,
        headers: {
          "x-actor-roles": "admin",
          "x-actor-id": "spoofed-root",
          "idempotency-key": "idem-spoof-001",
        },
        body: buildValidPanelPayload(),
      },
      service,
      authConfig
    );
    expect(spoofedAuth.status).toBe(401);

    const operatorToken = issueAlcalenBearerToken(
      { sub: "user-op-1", tenantId: "tenant-alpha", roles: ["operator"] },
      SIGNING_SECRET
    );
    const auditorToken = issueAlcalenBearerToken(
      { sub: "user-aud-1", tenantId: "tenant-alpha", roles: ["auditor"] },
      SIGNING_SECRET
    );

    const crossTenantIdor = await handleMultiHostPanelRequest(
      {
        method: "GET",
        path: MULTI_HOST_PANEL_ROUTE,
        headers: {
          authorization: `Bearer ${operatorToken}`,
          "x-tenant-id": "tenant-beta",
        },
      },
      service,
      authConfig
    );
    expect(crossTenantIdor.status).toBe(403);

    const forbiddenRole = await handleMultiHostPanelRequest(
      {
        method: "POST",
        path: MULTI_HOST_PANEL_ROUTE,
        headers: {
          authorization: `Bearer ${auditorToken}`,
          "idempotency-key": "idem-forbid-001",
        },
        body: buildValidPanelPayload(),
      },
      service,
      authConfig
    );
    expect(forbiddenRole.status).toBe(403);

    const invalidSchema = await handleMultiHostPanelRequest(
      {
        method: "POST",
        path: MULTI_HOST_PANEL_ROUTE,
        headers: {
          authorization: `Bearer ${operatorToken}`,
          "idempotency-key": "idem-invalid-001",
        },
        body: {
          panelName: "Broken Panel",
          hosts: [],
        },
      },
      service,
      authConfig
    );
    expect(invalidSchema.status).toBe(400);

    const created = await handleMultiHostPanelRequest(
      {
        method: "POST",
        path: MULTI_HOST_PANEL_ROUTE,
        headers: {
          authorization: `Bearer ${operatorToken}`,
          "idempotency-key": "idem-valid-ctrl-001",
        },
        body: buildValidPanelPayload(),
      },
      service,
      authConfig
    );
    expect(created.status).toBe(201);
    expect(created.headers["Cache-Control"]).toBe("no-store");
    const createdBody = created.body as { data: MultiHostPanelState };

    const stalePatch = await handleMultiHostPanelRequest(
      {
        method: "PATCH",
        path: MULTI_HOST_PANEL_ROUTE,
        headers: {
          authorization: `Bearer ${operatorToken}`,
        },
        body: {
          schemaVersion: "internal.core.v1",
          id: createdBody.data.id,
          expectedVersion: 99,
          deltaId: "delta-stale-001",
          originNodeId: "node-x",
          lamportClock: 5,
          vectorClock: { "node-x": 5 },
          operation: "COMPACT_SNAPSHOT",
        },
      },
      service,
      authConfig
    );
    expect(stalePatch.status).toBe(409);

    await expect(repository.updateOptimistic(createdBody.data, 99)).rejects.toBeInstanceOf(
      OptimisticLockConflictError
    );
  });
});
