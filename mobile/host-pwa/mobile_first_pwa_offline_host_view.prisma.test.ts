import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateModelDelegate,
  AlcalenStateRow,
  AlcalenUsageLedgerDelegate,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createMobilePwaOfflineHostPrismaRouteHandlers,
  verifyPwaManifestSignature,
} from "./mobile_first_pwa_offline_host_view_prisma_repository";

const SIGNING_SECRET = "alcalen_f76_test_secret_32_bytes_minimum_length";

function createTestDeps() {
  const rows = new Map<string, AlcalenStateRow>();
  const ledger: AlcalenUsageLedgerRow[] = [];

  const delegate: AlcalenStateModelDelegate = {
    async findUnique({ where }) {
      if ("id" in where && where.id) return rows.get(where.id) ?? null;
      if ("tenantId_idempotencyKey" in where && where.tenantId_idempotencyKey) {
        const { tenantId, idempotencyKey } = where.tenantId_idempotencyKey;
        for (const r of rows.values()) {
          if (r.tenantId === tenantId && r.idempotencyKey === idempotencyKey) return r;
        }
      }
      return null;
    },
    async findFirst({ where }) {
      for (const r of rows.values()) {
        if (
          (where.id === undefined || r.id === where.id) &&
          (where.tenantId === undefined || r.tenantId === where.tenantId) &&
          (where.deletedAt === undefined || r.deletedAt === where.deletedAt)
        ) {
          return r;
        }
      }
      return null;
    },
    async findMany({ where }) {
      return [...rows.values()].filter(
        (r) =>
          r.tenantId === where.tenantId &&
          (where.status === undefined || r.status === where.status) &&
          (where.deletedAt === undefined || r.deletedAt === where.deletedAt)
      );
    },
    async create({ data }) {
      const now = new Date();
      const row: AlcalenStateRow = { ...data, deletedAt: null, createdAt: now, updatedAt: now };
      rows.set(row.id, row);
      return row;
    },
    async upsert({ where, create, update }) {
      const existing = await this.findUnique({ where });
      if (!existing) return this.create({ data: create });
      const updated: AlcalenStateRow = { ...existing, ...update, updatedAt: new Date() };
      rows.set(updated.id, updated);
      return updated;
    },
    async updateMany({ where, data }) {
      let count = 0;
      for (const [id, r] of rows.entries()) {
        if (
          r.id === where.id &&
          r.tenantId === where.tenantId &&
          (where.version === undefined || r.version === where.version) &&
          (where.deletedAt === undefined || r.deletedAt === where.deletedAt)
        ) {
          rows.set(id, { ...r, ...data, updatedAt: new Date() });
          count += 1;
        }
      }
      return { count };
    },
    async deleteMany({ where }) {
      let count = 0;
      for (const [id, r] of rows.entries()) {
        if (r.tenantId === where.tenantId && (where.id === undefined || r.id === where.id)) {
          rows.delete(id);
          count += 1;
        }
      }
      return { count };
    },
  };

  const usageLedger: AlcalenUsageLedgerDelegate = {
    async create({ data }) {
      const row: AlcalenUsageLedgerRow = { ...data, createdAt: new Date() };
      ledger.push(row);
      return row;
    },
    async findMany({ where }) {
      return ledger.filter((r) => r.tenantId === where.tenantId);
    },
  };

  const resolveAuth = createDbAlcalenAuthResolver({
    prisma: {
      apiKey: {
        async findUnique() {
          return null;
        },
      },
      session: {
        async findUnique() {
          return null;
        },
      },
      membership: {
        async findFirst() {
          return null;
        },
      },
    },
    signingSecret: SIGNING_SECRET,
  });

  const handlers = createMobilePwaOfflineHostPrismaRouteHandlers({
    prisma: { alcalenMobilePwaHostF76: delegate, alcalenUsageLedger: usageLedger },
    resolveAuth,
    signingSecret: SIGNING_SECRET,
  });

  return { handlers, ledger };
}

describe("R18-F76 Mobile-First PWA & Offline Host View Prisma Route", () => {
  it("executes full CRUD, hashes push endpoint, verifies PWA compliance and HMAC signature, enforces optimistic lock 409, and records 3 audit ledger entries", async () => {
    const { handlers, ledger } = createTestDeps();
    const token = issueAlcalenBearerToken(
      { sub: "usr-76", tenantId: "tenant-76", roles: ["admin"] },
      SIGNING_SECRET
    );
    const pushEndpointUrl = "https://push.alcalen.example/subscriptions/device-001";
    const expectedPushHash = createHmac("sha256", SIGNING_SECRET)
      .update(`tenant-76|${pushEndpointUrl}`)
      .digest("hex");
    const body = {
      hostDeviceId: "ios-host-001",
      offlineCacheScope: "next_7_days",
      webAuthnEnforced: true,
      pushEndpointUrl,
      lighthousePwaScore: 98,
      mobileLoadLatencyMs: 620,
      cacheAgeSeconds: 420,
      syncGeneration: 2,
    };

    const createRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/mobile-pwa-offline-host", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-f76-001",
        },
        body: JSON.stringify(body),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { data: AlcalenStateRow };
    expect(created.data.payloadJson).not.toContain(pushEndpointUrl);
    const payload = JSON.parse(created.data.payloadJson) as Record<string, unknown>;
    expect(payload.featureId).toBe("R18-F76");
    expect(payload.contractVersion).toBe("internal.core.v1");
    expect(payload.pwaCompliant).toBe(true);
    expect(payload.backgroundSyncRequired).toBe(true);
    expect(payload.pushEndpointHash).toBe(expectedPushHash);
    expect(payload.pushEndpointUrl).toBeUndefined();
    expect(
      verifyPwaManifestSignature(
        String(payload.cacheManifestDigest),
        String(payload.manifestSignature),
        SIGNING_SECRET
      )
    ).toBe(true);
    expect(ledger).toHaveLength(1);

    const replayRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/mobile-pwa-offline-host", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-f76-001",
        },
        body: JSON.stringify(body),
      })
    );
    expect(replayRes.status).toBe(200);
    expect(ledger).toHaveLength(1);

    const listRes = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/mobile-pwa-offline-host", {
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { data: AlcalenStateRow[] };
    expect(listed.data).toHaveLength(1);

    const patchRes = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/mobile-pwa-offline-host", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 1, status: "SYNCED" }),
      })
    );
    expect(patchRes.status).toBe(200);
    expect(ledger).toHaveLength(2);

    const staleRes = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/mobile-pwa-offline-host", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 1, status: "REVOKED" }),
      })
    );
    expect(staleRes.status).toBe(409);

    const delRes = await handlers.DELETE(
      new Request(`https://alcalen.test/api/v2/alcalen/mobile-pwa-offline-host?id=${created.data.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(delRes.status).toBe(200);
    expect(ledger).toHaveLength(3);
  });

  it("rejects unsafe SSRF push endpoint URLs with 400", async () => {
    const { handlers } = createTestDeps();
    const token = issueAlcalenBearerToken(
      { sub: "usr-76", tenantId: "tenant-76", roles: ["admin"] },
      SIGNING_SECRET
    );

    const ssrfRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/mobile-pwa-offline-host", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          hostDeviceId: "ssrf-host-001",
          offlineCacheScope: "today_only",
          webAuthnEnforced: true,
          pushEndpointUrl: "https://127.0.0.1/internal/push",
          lighthousePwaScore: 99,
          mobileLoadLatencyMs: 400,
        }),
      })
    );
    expect(ssrfRes.status).toBe(400);
  });

  it("enforces 401 unauthenticated, 403 cross-tenant IDOR, and 400 DAG cycle rejection", async () => {
    const { handlers } = createTestDeps();
    const unauth = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/mobile-pwa-offline-host")
    );
    expect(unauth.status).toBe(401);

    const token = issueAlcalenBearerToken(
      { sub: "usr-76", tenantId: "tenant-76", roles: ["admin"] },
      SIGNING_SECRET
    );
    const idor = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/mobile-pwa-offline-host?tenantId=tenant-other", {
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(idor.status).toBe(403);

    const cycleRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/mobile-pwa-offline-host", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          hostDeviceId: "cycle-host-001",
          offlineCacheScope: "next_30_days",
          webAuthnEnforced: true,
          lighthousePwaScore: 96,
          mobileLoadLatencyMs: 500,
          pwaNodes: ["pA", "pB"],
          pwaEdges: [
            { from: "pA", to: "pB" },
            { from: "pB", to: "pA" },
          ],
        }),
      })
    );
    expect(cycleRes.status).toBe(400);
  });
});
