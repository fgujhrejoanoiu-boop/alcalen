import { describe, expect, it, vi } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateModelDelegate,
  AlcalenStateRow,
  AlcalenUsageLedgerDelegate,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  buildOutboxCloudEvent,
  buildRetryBackoffSchedule,
  computeDeterministicBackoffMs,
  createR03CloudEventsPrismaRouteHandlers,
  resolveOutboxBatchState,
} from "./r03_cloudevents_prisma_repository";

const SECRET = "alcalen-f13-cloudevents-signing-secret-key-2026-prod";

function createCloudEventsPrismaHarness() {
  const rows: AlcalenStateRow[] = [];
  const ledger: AlcalenUsageLedgerRow[] = [];
  const model: AlcalenStateModelDelegate = {
    create: vi.fn(async ({ data }) => {
      const row: AlcalenStateRow = { ...data, deletedAt: null, createdAt: new Date(), updatedAt: new Date() };
      rows.push(row);
      return row;
    }),
    upsert: vi.fn(async ({ where, create, update }) => {
      const idx = rows.findIndex(
        (r) =>
          r.tenantId === where.tenantId_idempotencyKey.tenantId &&
          r.idempotencyKey === where.tenantId_idempotencyKey.idempotencyKey
      );
      if (idx >= 0) {
        const cur = rows[idx];
        const next: AlcalenStateRow = {
          ...cur,
          status: update.status ?? cur.status,
          version: update.version ?? cur.version,
          payloadJson: update.payloadJson ?? cur.payloadJson,
          auditChecksum: update.auditChecksum ?? cur.auditChecksum,
          deletedAt: update.deletedAt !== undefined ? update.deletedAt : cur.deletedAt,
          updatedAt: new Date(),
        };
        rows[idx] = next;
        return next;
      }
      const row: AlcalenStateRow = {
        ...create,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      rows.push(row);
      return row;
    }),
    findFirst: vi.fn(
      async ({ where }) =>
        rows.find(
          (r) =>
            r.tenantId === where.tenantId &&
            (where.id === undefined || r.id === where.id) &&
            (where.deletedAt === undefined || r.deletedAt === null)
        ) ?? null
    ),
    findUnique: vi.fn(async ({ where }) => {
      if ("id" in where) return rows.find((r) => r.id === where.id) ?? null;
      return (
        rows.find(
          (r) =>
            r.tenantId === where.tenantId_idempotencyKey.tenantId &&
            r.idempotencyKey === where.tenantId_idempotencyKey.idempotencyKey
        ) ?? null
      );
    }),
    findMany: vi.fn(async ({ where }) =>
      rows.filter(
        (r) =>
          r.tenantId === where.tenantId &&
          (where.status === undefined || r.status === where.status) &&
          (where.deletedAt === undefined || r.deletedAt === null)
      )
    ),
    updateMany: vi.fn(async ({ where, data }) => {
      let count = 0;
      for (const r of rows) {
        if (
          r.id === where.id &&
          r.tenantId === where.tenantId &&
          (where.version === undefined || r.version === where.version) &&
          (where.deletedAt === undefined || r.deletedAt === null)
        ) {
          if (data.status !== undefined) r.status = data.status;
          if (data.version !== undefined) r.version = data.version;
          if (data.payloadJson !== undefined) r.payloadJson = data.payloadJson;
          if (data.auditChecksum !== undefined) r.auditChecksum = data.auditChecksum;
          if (data.deletedAt !== undefined) r.deletedAt = data.deletedAt;
          count += 1;
        }
      }
      return { count };
    }),
    deleteMany: vi.fn(async () => ({ count: 0 })),
  };
  const usageLedger: AlcalenUsageLedgerDelegate = {
    create: vi.fn(async ({ data }) => {
      const row: AlcalenUsageLedgerRow = { ...data, createdAt: new Date() };
      ledger.push(row);
      return row;
    }),
    findMany: vi.fn(async () => ledger),
  };
  return { model, usageLedger, rows, ledger };
}

function authHeaders(tenantId: string, roles: ("admin" | "operator" | "member" | "auditor" | "service")[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    authorization: `Bearer ${issueAlcalenBearerToken(
      { sub: `user-${tenantId}`, tenantId, roles, iat: nowSec, exp: nowSec + 300 },
      SECRET
    )}`,
  };
}

function createTestHandlers() {
  const harness = createCloudEventsPrismaHarness();
  const resolveAuth = createDbAlcalenAuthResolver({
    prisma: {
      apiKey: { findUnique: vi.fn(async () => null) },
      session: { findUnique: vi.fn(async () => null) },
      membership: { findFirst: vi.fn(async () => null) },
    },
    signingSecret: SECRET,
  });
  const handlers = createR03CloudEventsPrismaRouteHandlers({
    prisma: { alcalenCloudeventsOutboxF13: harness.model, alcalenUsageLedger: harness.usageLedger },
    resolveAuth,
    signingSecret: SECRET,
    circuitBreaker: new TenantCircuitBreaker(),
    rateLimiter: new TenantTokenBucketLimiter(50, 10),
  });
  return { handlers, ...harness };
}

describe("R18-F13 R03 CloudEvents & Durable Workflow Bridge — Live Prisma & Route Suite", () => {
  it("builds valid CloudEvents 1.0 envelopes, deterministic SHA-256 backoff schedules, and outbox states", () => {
    const fixedTime = "2026-12-19T00:00:00.000Z";
    const event = buildOutboxCloudEvent({
      tenantId: "org-100",
      workflowId: "wf-booking-sync",
      source: "/alcalen/workflows/n8n",
      type: "com.meridian.r18.r03_cloudevents_durable_workflow_bridge.v1",
      data: { bookingId: "bk-99" },
      signingSecret: SECRET,
      timeIso: fixedTime,
    });
    expect(event.specversion).toBe("1.0");
    expect(event.datacontenttype).toBe("application/json");
    expect(event.source).toBe("/alcalen/workflows/n8n");
    expect(event.time).toBe(fixedTime);
    expect(event.id.startsWith("ce-")).toBe(true);
    expect(event.signature.length).toBe(64);

    const delayA1 = computeDeterministicBackoffMs("seed-a", 1, 1000, 30_000);
    const delayA1Repeat = computeDeterministicBackoffMs("seed-a", 1, 1000, 30_000);
    const delayA2 = computeDeterministicBackoffMs("seed-a", 2, 1000, 30_000);
    expect(delayA1).toBe(delayA1Repeat);
    expect(delayA1).toBeGreaterThanOrEqual(1000);
    expect(delayA1).toBeLessThanOrEqual(1250);
    expect(delayA2).toBeGreaterThanOrEqual(2000);

    const schedule = buildRetryBackoffSchedule("seed-a", 4, 1000, 10_000);
    expect(schedule).toHaveLength(4);
    expect(schedule[3].delayMs).toBeLessThanOrEqual(10_000);

    expect(resolveOutboxBatchState(1, 5)).toBe("ENQUEUED");
    expect(resolveOutboxBatchState(5, 5)).toBe("DEAD_LETTER");
    expect(resolveOutboxBatchState(2, 5, "DISPATCHED")).toBe("DISPATCHED");
  });

  it("handles authenticated POST/GET/PATCH/DELETE lifecycle, CloudEvents 1.0, idempotency, 409 lock, and immutable ledger", async () => {
    const { handlers, ledger } = createTestHandlers();
    const headers = authHeaders("org-42", ["admin"]);
    const baseUrl = "https://alcalen.local/api/v2/alcalen/cloudevents-bridge";
    const payload = {
      workflowId: "wf-n8n-001",
      targetBridge: "n8n",
      source: "/alcalen/workflows/n8n",
      eventData: { trigger: "booking.confirmed", bookingId: "bk-101" },
      attempt: 1,
      maxAttempts: 4,
      baseDelayMs: 500,
      maxDelayMs: 10_000,
      workflowNodes: ["ingest", "enrich", "dispatch"],
      workflowEdges: [
        { from: "ingest", to: "enrich" },
        { from: "enrich", to: "dispatch" },
      ],
    };

    const createdRes = await handlers.handlePost(
      new Request(baseUrl, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json", "idempotency-key": "ce-outbox-1" },
        body: JSON.stringify(payload),
      })
    );
    expect(createdRes.status).toBe(201);
    const createdJson = await createdRes.json();
    expect(createdJson.event.specversion).toBe("1.0");
    expect(createdJson.event.type).toBe("com.meridian.r18.r03_cloudevents_durable_workflow_bridge.v1");
    expect(createdJson.event.datacontenttype).toBe("application/json");
    expect(ledger).toHaveLength(1);

    const storedPayload = JSON.parse(createdJson.data.payloadJson);
    expect(storedPayload.contractVersion).toBe("contracts.workflow.cloudevents.v1");
    expect(storedPayload.outboxState).toBe("ENQUEUED");
    expect(storedPayload.cloudEvent.specversion).toBe("1.0");
    expect(storedPayload.cloudEvent.datacontenttype).toBe("application/json");
    expect(storedPayload.retrySchedule).toHaveLength(4);

    const dupRes = await handlers.handlePost(
      new Request(baseUrl, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json", "idempotency-key": "ce-outbox-1" },
        body: JSON.stringify(payload),
      })
    );
    expect(dupRes.status).toBe(200);
    expect((await dupRes.json()).deduplicated).toBe(true);
    expect(ledger).toHaveLength(1);

    const getByIdRes = await handlers.handleGet(
      new Request(`${baseUrl}?id=${createdJson.data.id}`, { method: "GET", headers })
    );
    expect(getByIdRes.status).toBe(200);
    expect((await getByIdRes.json()).data.id).toBe(createdJson.data.id);

    const patchOk = await handlers.handlePatch(
      new Request(baseUrl, {
        method: "PATCH",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          id: createdJson.data.id,
          expectedVersion: 1,
          status: "DISPATCHED",
          outboxState: "DISPATCHED",
        }),
      })
    );
    expect(patchOk.status).toBe(200);
    expect((await patchOk.json()).data.version).toBe(2);
    expect(ledger).toHaveLength(2);

    const patchConflict = await handlers.handlePatch(
      new Request(baseUrl, {
        method: "PATCH",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          id: createdJson.data.id,
          expectedVersion: 1,
          status: "DEAD_LETTER",
        }),
      })
    );
    expect(patchConflict.status).toBe(409);

    const delRes = await handlers.handleDelete(
      new Request(`${baseUrl}?id=${createdJson.data.id}`, { method: "DELETE", headers })
    );
    expect(delRes.status).toBe(200);
    expect((await delRes.json()).deleted).toBe(true);
    expect(ledger).toHaveLength(3);

    const afterDeleteGet = await handlers.handleGet(
      new Request(`${baseUrl}?id=${createdJson.data.id}`, { method: "GET", headers })
    );
    expect(afterDeleteGet.status).toBe(404);
  });

  it("enforces fail-closed 401/403, cross-tenant IDOR isolation, 400 DAG cycle rejection, and SSE stream", async () => {
    const { handlers } = createTestHandlers();
    const baseUrl = "https://alcalen.local/api/v2/alcalen/r03-cloudevents-durable-workflow-bridge";

    const unauth = await handlers.handleGet(new Request(baseUrl, { method: "GET" }));
    expect(unauth.status).toBe(401);

    const memberHeaders = authHeaders("org-alpha", ["member"]);
    const forbiddenPost = await handlers.handlePost(
      new Request(baseUrl, {
        method: "POST",
        headers: { ...memberHeaders, "content-type": "application/json" },
        body: JSON.stringify({ workflowId: "wf-denied", targetBridge: "n8n" }),
      })
    );
    expect(forbiddenPost.status).toBe(403);

    const tenantAHeaders = authHeaders("org-alpha", ["admin"]);
    const tenantBHeaders = authHeaders("org-beta", ["admin"]);

    const cyclicRes = await handlers.handlePost(
      new Request(baseUrl, {
        method: "POST",
        headers: { ...tenantAHeaders, "content-type": "application/json" },
        body: JSON.stringify({
          workflowId: "wf-cyclic",
          targetBridge: "temporal",
          workflowNodes: ["stepA", "stepB"],
          workflowEdges: [
            { from: "stepA", to: "stepB" },
            { from: "stepB", to: "stepA" },
          ],
        }),
      })
    );
    expect(cyclicRes.status).toBe(400);
    expect((await cyclicRes.json()).error.code).toBe("DAG_CYCLE_DETECTED");

    const createRes = await handlers.handlePost(
      new Request(baseUrl, {
        method: "POST",
        headers: { ...tenantAHeaders, "content-type": "application/json" },
        body: JSON.stringify({ workflowId: "wf-alpha-only", targetBridge: "n8n" }),
      })
    );
    expect(createRes.status).toBe(201);
    const createdId = (await createRes.json()).data.id;

    const idorGet = await handlers.handleGet(
      new Request(`${baseUrl}?id=${createdId}`, { method: "GET", headers: tenantBHeaders })
    );
    expect(idorGet.status).toBe(404);

    const idorTenantOverride = await handlers.handleGet(
      new Request(`${baseUrl}?tenantId=org-alpha`, { method: "GET", headers: tenantBHeaders })
    );
    expect(idorTenantOverride.status).toBe(403);

    const idorPatch = await handlers.handlePatch(
      new Request(baseUrl, {
        method: "PATCH",
        headers: { ...tenantBHeaders, "content-type": "application/json" },
        body: JSON.stringify({ id: createdId, expectedVersion: 1, status: "DEAD_LETTER" }),
      })
    );
    expect(idorPatch.status).toBe(404);

    const idorDelete = await handlers.handleDelete(
      new Request(`${baseUrl}?id=${createdId}`, { method: "DELETE", headers: tenantBHeaders })
    );
    expect(idorDelete.status).toBe(404);

    const sseRes = await handlers.handleGet(
      new Request(`${baseUrl}?stream=sse`, { method: "GET", headers: tenantAHeaders })
    );
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    const sseBody = await sseRes.text();
    expect(sseBody).toContain("event: progress");
    expect(sseBody).toContain("event: snapshot");
    expect(sseBody).toContain(createdId);
  });
});
