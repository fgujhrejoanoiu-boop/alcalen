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
import { createTwoWayMeshPrismaRouteHandlers } from "./two_way_mesh_prisma_repository";

const SECRET = "alcalen-f08-test-signing-secret-key-2026-prod";
const BASE_URL = "https://alcalen.local/api/v2/alcalen/two-way-google-outlook-caldav-mesh";

function createStateModelHarness(rows: AlcalenStateRow[]): AlcalenStateModelDelegate {
  return {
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
        const current = rows[idx];
        const next: AlcalenStateRow = {
          ...current,
          status: update.status ?? current.status,
          version: update.version ?? current.version,
          payloadJson: update.payloadJson ?? current.payloadJson,
          auditChecksum: update.auditChecksum ?? current.auditChecksum,
          deletedAt: update.deletedAt !== undefined ? update.deletedAt : current.deletedAt,
          updatedAt: new Date(),
        };
        rows[idx] = next;
        return next;
      }
      const created: AlcalenStateRow = {
        ...create,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      rows.push(created);
      return created;
    }),
    findFirst: vi.fn(async ({ where }) => {
      return (
        rows.find(
          (r) =>
            r.tenantId === where.tenantId &&
            (where.id === undefined || r.id === where.id) &&
            (where.deletedAt === undefined || r.deletedAt === null)
        ) ?? null
      );
    }),
    findUnique: vi.fn(async ({ where }) => {
      if ("id" in where) {
        return rows.find((r) => r.id === where.id) ?? null;
      }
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
          r.updatedAt = new Date();
          count += 1;
        }
      }
      return { count };
    }),
    deleteMany: vi.fn(async () => ({ count: 0 })),
  };
}

function createPrismaHarness() {
  const rows: AlcalenStateRow[] = [];
  const ledger: AlcalenUsageLedgerRow[] = [];
  const model = createStateModelHarness(rows);
  const usageLedger: AlcalenUsageLedgerDelegate = {
    create: vi.fn(async ({ data }) => {
      const row: AlcalenUsageLedgerRow = { ...data, createdAt: new Date() };
      ledger.push(row);
      return row;
    }),
    findMany: vi.fn(async ({ where }) => ledger.filter((l) => l.tenantId === where.tenantId)),
  };
  return { model, usageLedger, rows, ledger };
}

function createTestSuiteContext(rateLimiter = new TenantTokenBucketLimiter(20, 5)) {
  const harness = createPrismaHarness();
  const resolveAuth = createDbAlcalenAuthResolver({
    prisma: {
      apiKey: { findUnique: vi.fn(async () => null) },
      session: { findUnique: vi.fn(async () => null) },
      membership: { findFirst: vi.fn(async () => null) },
    },
    signingSecret: SECRET,
  });
  const handlers = createTwoWayMeshPrismaRouteHandlers({
    prisma: {
      alcalenCoreF08State: harness.model,
      alcalenUsageLedger: harness.usageLedger,
    },
    resolveAuth,
    signingSecret: SECRET,
    circuitBreaker: new TenantCircuitBreaker(),
    rateLimiter,
  });
  return { ...harness, handlers };
}

function makeAuthHeader(tenantId: string, roles: ("admin" | "operator" | "member" | "auditor")[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  const token = issueAlcalenBearerToken(
    {
      sub: "actor-f08",
      tenantId,
      roles,
      iat: nowSec,
      exp: nowSec + 300,
    },
    SECRET
  );
  return { authorization: `Bearer ${token}` };
}

describe("R18-F08 Two-Way Google/Outlook/CalDAV Mesh — Live Prisma & Route Suite", () => {
  it("handles 201 create, CloudEvents 1.0, 200 Idempotency-Key dedup, and 200 SSE stream", async () => {
    const { model, usageLedger, ledger, handlers } = createTestSuiteContext();
    const authHeaders = makeAuthHeader("team-80", ["admin"]);
    const body = {
      calendarProvider: "GOOGLE",
      externalCalendarId: "primary@workspace.example",
      syncCursor: "cursor-v1-abc",
      conflictStrategy: "LATEST_ETAG",
      syncNodes: ["google-in", "etag-merge", "caldav-out"],
      syncEdges: [
        { from: "google-in", to: "etag-merge" },
        { from: "etag-merge", to: "caldav-out" },
      ],
    };

    const res1 = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json", "idempotency-key": "idem-f08-1" },
        body: JSON.stringify(body),
      })
    );
    expect(res1.status).toBe(201);
    expect(res1.headers.get("Cache-Control")).toBe("no-store");
    const json1 = await res1.json();
    expect(json1.deduplicated).toBe(false);
    expect(json1.event.specversion).toBe("1.0");
    expect(json1.event.type).toBe("com.meridian.r18.two_way_google_outlook_caldav_mesh.v1");
    expect(json1.event.source).toBe("/api/v2/alcalen/two-way-google-outlook-caldav-mesh");
    expect(typeof json1.event.signature).toBe("string");
    const payload = JSON.parse(json1.data.payloadJson) as Record<string, unknown>;
    expect(payload.etagDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(payload.isolateQuotaMs).toBe(20);
    expect(payload.degradedFallback).toBe(false);
    expect(model.upsert).toHaveBeenCalledTimes(1);
    expect(usageLedger.create).toHaveBeenCalledTimes(1);
    expect(ledger.length).toBe(1);

    const resDup = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json", "idempotency-key": "idem-f08-1" },
        body: JSON.stringify(body),
      })
    );
    expect(resDup.status).toBe(200);
    const jsonDup = await resDup.json();
    expect(jsonDup.deduplicated).toBe(true);
    expect(ledger.length).toBe(1);

    const sseRes = await handlers.GET(new Request(`${BASE_URL}?stream=sse`, { headers: authHeaders }));
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("Content-Type")).toContain("text/event-stream");
    const sseBody = await sseRes.text();
    expect(sseBody).toContain("event: progress");
    expect(sseBody).toContain("event: snapshot");
  });

  it("enforces 409 optimistic lock conflict on PATCH and preserves immutable ledger on 200 DELETE", async () => {
    const { model, ledger, handlers } = createTestSuiteContext();
    const authHeaders = makeAuthHeader("team-81", ["operator"]);

    const createRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json", "idempotency-key": "idem-f08-2" },
        body: JSON.stringify({
          calendarProvider: "OUTLOOK",
          externalCalendarId: "outlook-cal-01",
          syncCursor: "delta-token-01",
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const created = await createRes.json();

    const conflictRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...authHeaders, "content-type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 99, status: "CONFLICT" }),
      })
    );
    expect(conflictRes.status).toBe(409);

    const updateRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...authHeaders, "content-type": "application/json" },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: 1,
          status: "ACTIVE",
          syncCursor: "delta-token-02",
        }),
      })
    );
    expect(updateRes.status).toBe(200);
    expect(ledger.length).toBe(2);

    const delRes = await handlers.DELETE(
      new Request(`${BASE_URL}?id=${created.data.id}`, {
        method: "DELETE",
        headers: authHeaders,
      })
    );
    expect(delRes.status).toBe(200);
    expect(model.updateMany).toHaveBeenCalled();
    expect(ledger.length).toBe(3);
  });

  it("rejects 401 spoofed headers, 403 viewer/cross-tenant, 400 Zod & cyclic DAG, and 429 rate limit", async () => {
    const { handlers } = createTestSuiteContext(new TenantTokenBucketLimiter(2, 0.01));

    const spoofed = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "x-actor-roles": "admin",
          "x-actor-permissions": "write",
          "content-type": "application/json",
        },
        body: "{}",
      })
    );
    expect(spoofed.status).toBe(401);

    const viewerWrite = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...makeAuthHeader("team-82", ["auditor"]), "content-type": "application/json" },
        body: "{}",
      })
    );
    expect(viewerWrite.status).toBe(403);

    const crossTenant = await handlers.GET(
      new Request(`${BASE_URL}?tenantId=team-999`, {
        headers: makeAuthHeader("team-82", ["admin"]),
      })
    );
    expect(crossTenant.status).toBe(403);

    const adminHeaders = makeAuthHeader("team-82", ["admin"]);
    const badZod = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...adminHeaders, "content-type": "application/json" },
        body: JSON.stringify({
          calendarProvider: "ICLOUD",
          externalCalendarId: "x",
          syncCursor: "",
        }),
      })
    );
    expect(badZod.status).toBe(400);

    const cyclicDag = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...adminHeaders, "content-type": "application/json" },
        body: JSON.stringify({
          calendarProvider: "CALDAV",
          externalCalendarId: "caldav-main",
          syncCursor: "sync-token-1",
          syncNodes: ["google", "caldav"],
          syncEdges: [
            { from: "google", to: "caldav" },
            { from: "caldav", to: "google" },
          ],
        }),
      })
    );
    expect(cyclicDag.status).toBe(400);

    const throttled = await handlers.GET(new Request(BASE_URL, { headers: adminHeaders }));
    expect(throttled.status).toBe(429);
    expect(throttled.headers.get("Retry-After")).toBeTruthy();
  });
});
