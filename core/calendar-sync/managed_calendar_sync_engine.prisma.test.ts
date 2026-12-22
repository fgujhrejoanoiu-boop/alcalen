import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  computeAdaptiveBackoffPlan,
  createManagedCalendarSyncPrismaRouteHandlers,
  encryptOAuthTokenAes256Gcm,
  type ManagedCalendarSyncPrismaDeps,
} from "./managed_calendar_sync_prisma_repository";

const SECRET = "alcalen-f46-calendar-sync-engine-secret-2026-prod";

function createCalendarSyncHarness() {
  const rows: AlcalenStateRow[] = [];
  const ledger: AlcalenUsageLedgerRow[] = [];
  const delegate = {
    async create({ data }: { data: Omit<AlcalenStateRow, "deletedAt" | "createdAt" | "updatedAt"> }) {
      const row: AlcalenStateRow = { ...data, deletedAt: null, createdAt: new Date(), updatedAt: new Date() };
      rows.push(row);
      return row;
    },
    async upsert({
      where,
      create,
      update,
    }: {
      where: { tenantId_idempotencyKey: { tenantId: string; idempotencyKey: string } };
      create: Omit<AlcalenStateRow, "deletedAt" | "createdAt" | "updatedAt">;
      update: Partial<AlcalenStateRow>;
    }) {
      const idx = rows.findIndex(
        (r) =>
          r.tenantId === where.tenantId_idempotencyKey.tenantId &&
          r.idempotencyKey === where.tenantId_idempotencyKey.idempotencyKey
      );
      if (idx >= 0) {
        const cur = rows[idx];
        rows[idx] = {
          ...cur,
          status: update.status ?? cur.status,
          version: update.version ?? cur.version,
          payloadJson: update.payloadJson ?? cur.payloadJson,
          auditChecksum: update.auditChecksum ?? cur.auditChecksum,
          deletedAt: update.deletedAt !== undefined ? update.deletedAt : cur.deletedAt,
          updatedAt: new Date(),
        };
        return rows[idx];
      }
      const row: AlcalenStateRow = {
        ...create,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      rows.push(row);
      return row;
    },
    async findFirst({
      where,
    }: {
      where: { id?: string; tenantId: string; idempotencyKey?: string; deletedAt?: null };
    }) {
      return (
        rows.find(
          (r) =>
            r.tenantId === where.tenantId &&
            (where.id === undefined || r.id === where.id) &&
            (where.idempotencyKey === undefined || r.idempotencyKey === where.idempotencyKey) &&
            (where.deletedAt !== null || r.deletedAt === null)
        ) ?? null
      );
    },
    async findUnique({
      where,
    }: {
      where: { id: string } | { tenantId_idempotencyKey: { tenantId: string; idempotencyKey: string } };
    }) {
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
    },
    async findMany({ where }: { where: { tenantId: string; status?: string; deletedAt?: null } }) {
      return rows.filter(
        (r) =>
          r.tenantId === where.tenantId &&
          (where.status === undefined || r.status === where.status) &&
          (where.deletedAt !== null || r.deletedAt === null)
      );
    },
    async updateMany({
      where,
      data,
    }: {
      where: { id: string; tenantId: string; version?: number; deletedAt?: null };
      data: Partial<AlcalenStateRow>;
    }) {
      let count = 0;
      for (let i = 0; i < rows.length; i += 1) {
        const r = rows[i];
        if (
          r.id === where.id &&
          r.tenantId === where.tenantId &&
          (where.version === undefined || r.version === where.version) &&
          (where.deletedAt !== null || r.deletedAt === null)
        ) {
          rows[i] = {
            ...r,
            status: data.status ?? r.status,
            version: data.version ?? r.version,
            payloadJson: data.payloadJson ?? r.payloadJson,
            auditChecksum: data.auditChecksum ?? r.auditChecksum,
            deletedAt: data.deletedAt !== undefined ? data.deletedAt : r.deletedAt,
            updatedAt: new Date(),
          };
          count += 1;
        }
      }
      return { count };
    },
    async deleteMany({ where }: { where: { id?: string; tenantId: string } }) {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (rows[i].tenantId === where.tenantId && (where.id === undefined || rows[i].id === where.id)) {
          rows.splice(i, 1);
        }
      }
      return { count: before - rows.length };
    },
  };

  const prisma = {
    alcalenCalendarSyncConnectionF46: delegate,
    alcalenUsageLedger: {
      async create({ data }: { data: Omit<AlcalenUsageLedgerRow, "createdAt"> }) {
        const row: AlcalenUsageLedgerRow = { ...data, createdAt: new Date() };
        ledger.push(row);
        return row;
      },
      async findMany({ where }: { where: { tenantId: string; featureId?: string } }) {
        return ledger.filter(
          (l) =>
            l.tenantId === where.tenantId &&
            (where.featureId === undefined || l.featureId === where.featureId)
        );
      },
    },
    apiKey: { findUnique: async () => null },
    session: { findUnique: async () => null },
    membership: { findFirst: async () => null },
  };

  const resolveAuth = createDbAlcalenAuthResolver({ prisma, signingSecret: SECRET });
  const deps: ManagedCalendarSyncPrismaDeps = { prisma, resolveAuth, signingSecret: SECRET };
  return { handlers: createManagedCalendarSyncPrismaRouteHandlers(deps), rows, ledger };
}

function bearerHeader(tenantId: string, role: "admin" | "operator" = "admin"): string {
  return `Bearer ${issueAlcalenBearerToken({ sub: "usr_f46", tenantId, roles: [role] }, SECRET)}`;
}

describe("R18-F46 Managed Calendar Sync Engine (CalDAV/EWS)", () => {
  it("encrypts OAuth tokens with AES-256-GCM and computes adaptive backoff for provider 429s", () => {
    const token = "ya29.a0AfH6SMC_super_secret_oauth_token";
    const encrypted = encryptOAuthTokenAes256Gcm(token, SECRET);
    expect(encrypted.algorithm).toBe("aes-256-gcm");
    expect(encrypted.ciphertextHex).not.toContain(token);
    expect(encrypted.ivHex.length).toBe(24);
    expect(encrypted.authTagHex.length).toBe(32);

    const healthy = computeAdaptiveBackoffPlan(0, 620);
    expect(healthy.adaptiveBackoffActive).toBe(false);
    expect(healthy.slaWithin3sDelta).toBe(true);

    const throttled = computeAdaptiveBackoffPlan(3, 4200);
    expect(throttled.adaptiveBackoffActive).toBe(true);
    expect(throttled.backoffMs).toBe(2000);
    expect(throttled.slaWithin3sDelta).toBe(false);
    expect(throttled.recommendedState).toBe("BACKOFF_THROTTLED");
  });

  it("supports full authenticated CRUD lifecycle with AES-256-GCM encryption, idempotency, and optimistic locking", async () => {
    const { handlers } = createCalendarSyncHarness();
    const auth = bearerHeader("tenant_sync_a");
    const rawToken = "ews_secret_refresh_token_987654321";

    const createReq = new Request("https://alcalen.test/api/v2/alcalen/calendar-sync-engine", {
      method: "POST",
      headers: {
        authorization: auth,
        "content-type": "application/json",
        "idempotency-key": "f46-sync-001",
      },
      body: JSON.stringify({
        provider: "caldav",
        accountEmail: "ops@acme.example",
        oauthAccessToken: rawToken,
        workerPoolShard: "pool-eu-02",
        webhookDeltaLatencyMs: 910,
        providerRateLimitHits: 0,
      }),
    });
    const created = await handlers.POST(createReq);
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const createdBody = (await created.json()) as {
      data: { id: string; version: number; payloadJson: string };
    };
    expect(createdBody.data.payloadJson).not.toContain(rawToken);
    const parsedPayload = JSON.parse(createdBody.data.payloadJson) as {
      encryptedOAuth: { algorithm: string; context: string };
      slaWithin3sDelta: boolean;
    };
    expect(parsedPayload.encryptedOAuth.algorithm).toBe("aes-256-gcm");
    expect(parsedPayload.slaWithin3sDelta).toBe(true);
    expect(parsedPayload).not.toHaveProperty("nylasTaxEliminated");
    expect(JSON.parse(parsedPayload.encryptedOAuth.context)).toEqual([
      "tenant_sync_a",
      "caldav",
      "ops@acme.example",
    ]);

    const dedup = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/calendar-sync-engine", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f46-sync-001",
        },
        body: JSON.stringify({
          provider: "caldav",
          accountEmail: "ops@acme.example",
          oauthAccessToken: rawToken,
        }),
      })
    );
    expect(dedup.status).toBe(200);

    const conflict = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/calendar-sync-engine", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({ id: createdBody.data.id, expectedVersion: 99, status: "PAUSED" }),
      })
    );
    expect(conflict.status).toBe(409);

    const patched = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/calendar-sync-engine", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({
          id: createdBody.data.id,
          expectedVersion: 1,
          status: "BACKOFF_THROTTLED",
          providerRateLimitHits: 2,
        }),
      })
    );
    expect(patched.status).toBe(200);

    const listed = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/calendar-sync-engine", {
        method: "GET",
        headers: { authorization: auth },
      })
    );
    expect(listed.status).toBe(200);

    const deleted = await handlers.DELETE(
      new Request(`https://alcalen.test/api/v2/alcalen/calendar-sync-engine?id=${createdBody.data.id}`, {
        method: "DELETE",
        headers: { authorization: auth },
      })
    );
    expect(deleted.status).toBe(200);
  });

  it("enforces 401 unauth, 403 cross-tenant isolation, and 400 Kahn DAG cycle guard", async () => {
    const { handlers } = createCalendarSyncHarness();
    const unauth = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/calendar-sync-engine")
    );
    expect(unauth.status).toBe(401);

    const crossTenant = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/calendar-sync-engine?tenantId=tenant_other", {
        headers: { authorization: bearerHeader("tenant_sync_a") },
      })
    );
    expect(crossTenant.status).toBe(403);

    const cycle = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/calendar-sync-engine", {
        method: "POST",
        headers: {
          authorization: bearerHeader("tenant_sync_a"),
          "content-type": "application/json",
          "idempotency-key": "f46-cycle-001",
        },
        body: JSON.stringify({
          provider: "google",
          accountEmail: "cycle@acme.example",
          oauthAccessToken: "token_valid_length_12345",
          syncNodes: ["google", "caldav"],
          syncEdges: [
            { from: "google", to: "caldav" },
            { from: "caldav", to: "google" },
          ],
        }),
      })
    );
    expect(cycle.status).toBe(400);
  });
});
