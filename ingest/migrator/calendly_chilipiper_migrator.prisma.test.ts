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
  createCalendlyChiliPiperMigratorPrismaRouteHandlers,
  verifyMigrationManifestSignature,
} from "./calendly_chilipiper_migrator_prisma_repository";

const SIGNING_SECRET = "alcalen_f78_test_secret_32_bytes_minimum_length";

function createTestDeps() {
  const rows = new Map<string, AlcalenStateRow>();
  const ledger: AlcalenUsageLedgerRow[] = [];

  const delegate: AlcalenStateModelDelegate = {
    async findUnique({ where }) {
      if ("id" in where) return rows.get(where.id) ?? null;
      if ("tenantId_idempotencyKey" in where) {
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

  const handlers = createCalendlyChiliPiperMigratorPrismaRouteHandlers({
    prisma: { alcalenMigratorF78: delegate, alcalenUsageLedger: usageLedger },
    resolveAuth,
    signingSecret: SIGNING_SECRET,
  });

  return { handlers, ledger };
}

describe("R18-F78 One-Click Calendly/ChiliPiper Migrator Prisma Route", () => {
  it("executes full CRUD, purges plaintext OAuth token, dedupes redirects to 301, verifies HMAC signature, and enforces optimistic lock 409", async () => {
    const { handlers, ledger } = createTestDeps();
    const token = issueAlcalenBearerToken(
      { sub: "usr-78", tenantId: "tenant-78", roles: ["admin"] },
      SIGNING_SECRET
    );
    const rawOauthToken = "oauth_live_secret_token_987654321";
    const expectedOauthHash = createHmac("sha256", SIGNING_SECRET)
      .update(`tenant-78|${rawOauthToken}`)
      .digest("hex");
    const body = {
      sourceProvider: "calendly",
      eventTypesImported: 12,
      routingRulesImported: 8,
      teamsImported: 3,
      ruleFidelityPct: 98.5,
      estimatedMinutes: 7.5,
      legacyBookingUrls: [
        "https://calendly.com/acme/intro-call",
        "https://calendly.com/acme/intro-call",
        "https://calendly.com/acme/enterprise-demo",
      ],
      oauthTokenRaw: rawOauthToken,
    };

    const createRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/calendly-chilipiper-migrator", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-f78-001",
        },
        body: JSON.stringify(body),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { data: AlcalenStateRow };
    expect(created.data.payloadJson).not.toContain(rawOauthToken);

    const payload = JSON.parse(created.data.payloadJson) as {
      featureId: string;
      contractVersion: string;
      slaCompliant: boolean;
      oauthTokenHash: string | null;
      oauthTokenPurged: boolean;
      oauthTokenRaw?: string;
      legacyBookingUrls: string[];
      r29RedirectRules: Array<{ fromUrl: string; toSlug: string; statusCode: number }>;
      migrationDigest: string;
      manifestSignature: string;
    };
    expect(payload.featureId).toBe("R18-F78");
    expect(payload.contractVersion).toBe("internal.core.v1");
    expect(payload.slaCompliant).toBe(true);
    expect(payload.oauthTokenPurged).toBe(true);
    expect(payload.oauthTokenHash).toBe(expectedOauthHash);
    expect(payload.oauthTokenRaw).toBeUndefined();
    expect(payload.legacyBookingUrls).toHaveLength(2);
    expect(payload.r29RedirectRules).toHaveLength(2);
    expect(payload.r29RedirectRules[0]?.statusCode).toBe(301);
    expect(
      verifyMigrationManifestSignature(payload.migrationDigest, payload.manifestSignature, SIGNING_SECRET)
    ).toBe(true);
    expect(ledger).toHaveLength(1);

    const replayRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/calendly-chilipiper-migrator", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-f78-001",
        },
        body: JSON.stringify(body),
      })
    );
    expect(replayRes.status).toBe(200);

    const listRes = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/calendly-chilipiper-migrator", {
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { data: AlcalenStateRow[] };
    expect(listed.data).toHaveLength(1);

    const patchRes = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/calendly-chilipiper-migrator", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 1, status: "ACTIVE" }),
      })
    );
    expect(patchRes.status).toBe(200);

    const staleRes = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/calendly-chilipiper-migrator", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 1, status: "DEGRADED_FALLBACK" }),
      })
    );
    expect(staleRes.status).toBe(409);

    const delRes = await handlers.DELETE(
      new Request(`https://alcalen.test/api/v2/alcalen/calendly-chilipiper-migrator?id=${created.data.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(delRes.status).toBe(200);
    expect(ledger).toHaveLength(3);
  });

  it("enforces 401 unauthenticated, 403 cross-tenant IDOR, and 400 DAG cycle rejection", async () => {
    const { handlers } = createTestDeps();
    const unauth = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/calendly-chilipiper-migrator")
    );
    expect(unauth.status).toBe(401);

    const token = issueAlcalenBearerToken(
      { sub: "usr-78", tenantId: "tenant-78", roles: ["admin"] },
      SIGNING_SECRET
    );
    const idor = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/calendly-chilipiper-migrator?tenantId=tenant-other", {
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(idor.status).toBe(403);

    const cycleRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/calendly-chilipiper-migrator", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceProvider: "chilipiper",
          eventTypesImported: 4,
          routingRulesImported: 2,
          teamsImported: 1,
          ruleFidelityPct: 92,
          estimatedMinutes: 14,
          migrationNodes: ["mA", "mB"],
          migrationEdges: [
            { from: "mA", to: "mB" },
            { from: "mB", to: "mA" },
          ],
        }),
      })
    );
    expect(cycleRes.status).toBe(400);
  });
});
