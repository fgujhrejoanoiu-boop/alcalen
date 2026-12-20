import { describe, expect, it } from "vitest";
import {
  type AlcalenAuthConfig,
  issueAlcalenBearerToken,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { handleWeightedRoutingRequest } from "../../apps/api/v2/src/modules/alcalen/weighted-round-robin-sla-routing.controller";
import { WeightedRoutingPoolAdapter } from "./weighted_round_robin_sla_routing_adapter";
import { SqlWeightedRoutingRepository } from "./weighted_round_robin_sla_routing_repository";
import { WeightedRoutingService } from "./weighted_round_robin_sla_routing_service";

const SIGNING_SECRET = "alcalen-f01-signing-secret-32chars-minimum";
const AUDIT_SECRET = "alcalen-f01-audit-hmac-secret-32chars-min";
const NOW_MS = 1_790_000_000_000;

const AUTH_CONFIG: AlcalenAuthConfig = {
  signingSecret: SIGNING_SECRET,
  nowMs: () => NOW_MS,
};

function makeFixture() {
  const repository = new SqlWeightedRoutingRepository();
  const adapter = new WeightedRoutingPoolAdapter();
  const service = new WeightedRoutingService({ repository, adapter, auditSecret: AUDIT_SECRET });
  const tokenA = issueAlcalenBearerToken(
    { sub: "ops-a", tenantId: "tenant-a", roles: ["operator"] },
    SIGNING_SECRET,
    () => NOW_MS
  );
  const tokenB = issueAlcalenBearerToken(
    { sub: "ops-b", tenantId: "tenant-b", roles: ["operator"] },
    SIGNING_SECRET,
    () => NOW_MS
  );
  const memberTokenA = issueAlcalenBearerToken(
    { sub: "mem-a", tenantId: "tenant-a", roles: ["member"] },
    SIGNING_SECRET,
    () => NOW_MS
  );
  return { repository, adapter, service, tokenA, tokenB, memberTokenA };
}

const VALID_PAYLOAD = {
  schemaVersion: "internal.core.v1" as const,
  idempotencyKey: "idem-f01-000001",
  queueName: "enterprise-demo",
  slaDeadlineMs: 180,
  candidates: [
    { hostId: "ae-1", weight: 5, activeLoad: 3, maxCapacity: 10, avgResponseMs: 65, healthy: true },
    { hostId: "ae-2", weight: 8, activeLoad: 1, maxCapacity: 10, avgResponseMs: 55, healthy: true },
  ],
  stages: [
    { stageId: "intake", dependsOn: [], priority: 10 },
    { stageId: "assign", dependsOn: ["intake"], priority: 5 },
  ],
};

describe("R18-F01 Weighted Round-Robin & SLA Routing", () => {
  it("routes to highest effective weight host, replays idempotently, and records HMAC-SHA256 checksum", async () => {
    const { service, tokenA } = makeFixture();
    const res1 = await handleWeightedRoutingRequest(
      {
        method: "POST",
        headers: { authorization: `Bearer ${tokenA}` },
        body: VALID_PAYLOAD,
      },
      service,
      AUTH_CONFIG
    );

    expect(res1.status).toBe(201);
    expect(res1.headers["Cache-Control"]).toBe("no-store");
    const body1 = res1.body as { data: { id: string; selectedHostId: string; auditChecksum: string } };
    expect(body1.data.selectedHostId).toBe("ae-2");
    expect(body1.data.auditChecksum).toMatch(/^[a-f0-9]{64}$/);

    const res2 = await handleWeightedRoutingRequest(
      {
        method: "POST",
        headers: { authorization: `Bearer ${tokenA}` },
        body: VALID_PAYLOAD,
      },
      service,
      AUTH_CONFIG
    );
    expect(res2.status).toBe(200);
    expect((res2.body as { deduplicated: boolean; data: { id: string } }).deduplicated).toBe(true);
    expect((res2.body as { data: { id: string } }).data.id).toBe(body1.data.id);
  });

  it("isolates degraded-mode SES-2 fallback strictly per tenant and completes in <500ms", async () => {
    const { adapter, service, tokenA, tokenB } = makeFixture();
    adapter.setTenantDegraded("tenant-a", true);

    const resA = await handleWeightedRoutingRequest(
      { method: "POST", headers: { authorization: `Bearer ${tokenA}` }, body: VALID_PAYLOAD },
      service,
      AUTH_CONFIG
    );
    const resB = await handleWeightedRoutingRequest(
      { method: "POST", headers: { authorization: `Bearer ${tokenB}` }, body: VALID_PAYLOAD },
      service,
      AUTH_CONFIG
    );

    const dataA = (
      resA.body as { data: { status: string; fallbackUsed: boolean; measuredLatencyMs: number } }
    ).data;
    const dataB = (resB.body as { data: { status: string; fallbackUsed: boolean } }).data;
    expect(dataA.status).toBe("DEGRADED_FALLBACK");
    expect(dataA.fallbackUsed).toBe(true);
    expect(dataA.measuredLatencyMs).toBeLessThan(500);
    expect(dataB.status).toBe("ROUTED");
    expect(dataB.fallbackUsed).toBe(false);
  });

  it("rejects cyclic DAG definitions with 400 VALIDATION_ERROR", async () => {
    const { service, tokenA } = makeFixture();
    const res = await handleWeightedRoutingRequest(
      {
        method: "POST",
        headers: { authorization: `Bearer ${tokenA}` },
        body: {
          ...VALID_PAYLOAD,
          idempotencyKey: "idem-f01-cycle-01",
          stages: [
            { stageId: "a", dependsOn: ["b"], priority: 10 },
            { stageId: "b", dependsOn: ["a"], priority: 5 },
          ],
        },
      },
      service,
      AUTH_CONFIG
    );
    expect(res.status).toBe(400);
  });

  it("enforces optimistic locking (409 Conflict) on stale expectedVersion", async () => {
    const { service, tokenA } = makeFixture();
    const created = await handleWeightedRoutingRequest(
      { method: "POST", headers: { authorization: `Bearer ${tokenA}` }, body: VALID_PAYLOAD },
      service,
      AUTH_CONFIG
    );
    const id = (created.body as { data: { id: string } }).data.id;

    const okPatch = await handleWeightedRoutingRequest(
      {
        method: "PATCH",
        headers: { authorization: `Bearer ${tokenA}` },
        id,
        body: { status: "CANCELLED", expectedVersion: 1 },
      },
      service,
      AUTH_CONFIG
    );
    expect(okPatch.status).toBe(200);

    const conflictPatch = await handleWeightedRoutingRequest(
      {
        method: "PATCH",
        headers: { authorization: `Bearer ${tokenA}` },
        id,
        body: { status: "ROUTED", expectedVersion: 1 },
      },
      service,
      AUTH_CONFIG
    );
    expect(conflictPatch.status).toBe(409);
  });

  it("returns 401 on missing/spoofed credentials and 403 on cross-tenant IDOR or forbidden role", async () => {
    const { service, tokenA, memberTokenA } = makeFixture();

    const spoofed = await handleWeightedRoutingRequest(
      {
        method: "POST",
        headers: { "x-actor-roles": "admin", "x-tenant-id": "tenant-a" },
        body: VALID_PAYLOAD,
      },
      service,
      AUTH_CONFIG
    );
    expect(spoofed.status).toBe(401);

    const crossTenant = await handleWeightedRoutingRequest(
      {
        method: "GET",
        headers: { authorization: `Bearer ${tokenA}` },
        requestedTenantId: "tenant-b",
      },
      service,
      AUTH_CONFIG
    );
    expect(crossTenant.status).toBe(403);

    const forbiddenRole = await handleWeightedRoutingRequest(
      {
        method: "POST",
        headers: { authorization: `Bearer ${memberTokenA}` },
        body: VALID_PAYLOAD,
      },
      service,
      AUTH_CONFIG
    );
    expect(forbiddenRole.status).toBe(403);
  });
});
