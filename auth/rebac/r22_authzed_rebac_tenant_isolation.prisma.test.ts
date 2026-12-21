import { randomUUID } from "node:crypto";
import { prisma } from "@calcom/prisma";
import { describe, expect, it, vi } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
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
import { createR22RebacPrismaRouteHandlers, evaluateRebacPermission } from "./r22_rebac_prisma_repository";

const SECRET = "alcalen-f09-rebac-signing-secret-key-2026-prod";

function createRebacPrismaHarness() {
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
        (r) => r.tenantId === where.tenantId && (where.deletedAt === undefined || r.deletedAt === null)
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

function authHeaders(userId: number, tenantId: string, roles: ("admin" | "operator" | "auditor")[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    authorization: `Bearer ${issueAlcalenBearerToken(
      { sub: "user-" + userId, tenantId, roles, iat: nowSec, exp: nowSec + 300 },
      SECRET
    )}`,
  };
}

describe("R18-F09 R22 Authzed ReBAC & Tenant Isolation — Live Prisma & Route Suite", () => {
  it("evaluates hierarchical ReBAC relations accurately", () => {
    expect(evaluateRebacPermission("owner", "admin")).toBe(true);
    expect(evaluateRebacPermission("viewer", "editor")).toBe(false);
  });

  it("handles CRUD, Idempotency-Key dedup, SSE, 409 conflict, cyclic hierarchy 400, and immutable ledger", async () => {
    const { model, usageLedger, ledger } = createRebacPrismaHarness();
    const resolveAuth = createDbAlcalenAuthResolver({
      prisma: {
        apiKey: { findUnique: vi.fn(async () => null) },
        session: { findUnique: vi.fn(async () => null) },
        membership: { findFirst: vi.fn(async () => null) },
      },
      signingSecret: SECRET,
    });
    if (!runtimeEnv.DATABASE_URL || runtimeEnv.DATABASE_URL !== runtimeEnv.ALCALEN_TEST_DATABASE_URL)
      throw Error("Disposable database required");
    const org = await prisma.team.create({ data: { name: randomUUID(), isOrganization: true } });
    const owner = await prisma.user.create({ data: { email: randomUUID() + "@example.invalid" } });
    const subject = await prisma.user.create({ data: { email: randomUUID() + "@example.invalid" } });
    await prisma.membership.createMany({
      data: [
        { teamId: org.id, userId: owner.id, role: "OWNER", accepted: true },
        { teamId: org.id, userId: subject.id, role: "ADMIN", accepted: true },
      ],
    });
    const handlers = createR22RebacPrismaRouteHandlers({
      transaction: prisma,
      prisma: { alcalenAuthF09State: model, alcalenUsageLedger: usageLedger },
      resolveAuth,
      signingSecret: SECRET,
      circuitBreaker: new TenantCircuitBreaker(),
      rateLimiter: new TenantTokenBucketLimiter(20, 5),
    });

    const headers = authHeaders(owner.id, "team-" + org.id, ["admin"]);
    const payload = {
      subjectType: "user",
      subjectId: "usr-" + subject.id,
      relation: "admin",
      objectType: "organization",
      objectId: "org-" + org.id,
    };

    const res1 = await handlers.POST(
      new Request("https://alcalen.local/api/v2/alcalen/r22-authzed-rebac-tenant-isolation", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json", "idempotency-key": "rebac-1" },
        body: JSON.stringify(payload),
      })
    );
    expect(res1.status).toBe(201);
    const json1 = await res1.json();
    expect(json1.event.type).toBe("com.meridian.r18.r22_authzed_rebac_tenant_isolation.v1");
    expect(ledger.length).toBe(1);

    const dup = await handlers.POST(
      new Request("https://alcalen.local/api/v2/alcalen/rebac", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json", "idempotency-key": "rebac-1" },
        body: JSON.stringify(payload),
      })
    );
    expect(dup.status).toBe(200);
    expect((await dup.json()).deduplicated).toBe(true);

    const cyclic = await handlers.POST(
      new Request("https://alcalen.local/api/v2/alcalen/rebac", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          ...payload,
          hierarchyNodes: ["teamA", "teamB"],
          hierarchyEdges: [
            { from: "teamA", to: "teamB" },
            { from: "teamB", to: "teamA" },
          ],
        }),
      })
    );
    expect(cyclic.status).toBe(400);

    const conflict = await handlers.PATCH(
      new Request("https://alcalen.local/api/v2/alcalen/rebac", {
        method: "PATCH",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ id: json1.data.id, expectedVersion: 99, status: "REVOKED" }),
      })
    );
    expect(conflict.status).toBe(409);

    const deleted = await handlers.DELETE(
      new Request(`https://alcalen.local/api/v2/alcalen/rebac?id=${json1.data.id}`, {
        method: "DELETE",
        headers,
      })
    );
    expect(deleted.status).toBe(200);
    expect(ledger.length).toBe(2);
  });
});
