import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createExecDelegateProxyPrismaRouteHandlers,
  type ExecDelegateProxyPrismaDeps,
  evaluateExecDelegateProxy,
} from "./exec_delegate_proxy_prisma_repository";

const SECRET = "alcalen-f60-exec-delegate-proxy-secret-2026-prod";

function createExecDelegateHarness() {
  const rows: AlcalenStateRow[] = [];
  const ledger: AlcalenUsageLedgerRow[] = [];
  const delegate = {
    async create({ data }: { data: Omit<AlcalenStateRow, "deletedAt" | "createdAt" | "updatedAt"> }) {
      const row: AlcalenStateRow = {
        ...data,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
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
    alcalenExecDelegateProxyF60: delegate,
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
  const deps: ExecDelegateProxyPrismaDeps = { prisma, resolveAuth, signingSecret: SECRET };
  return { handlers: createExecDelegateProxyPrismaRouteHandlers(deps), rows, ledger };
}

function bearerHeader(tenantId: string, role: "admin" | "operator" = "admin"): string {
  return `Bearer ${issueAlcalenBearerToken({ sub: "usr_f60", tenantId, roles: [role] }, SECRET)}`;
}

beforeEach(() => {
  vi.stubEnv(
    "ALCALEN_DELEGATE_GRANTS",
    JSON.stringify([
      {
        tenantId: "tenant_exec_a",
        actorId: "usr_f60",
        executive: "exec_cfo_01",
        delegate: "ea_alex_02",
        tuple: "r22_tuple_cfo_02",
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      },
    ])
  );
});
afterEach(() => vi.unstubAllEnvs());
describe("R18-F60 Executive Delegate & Proxy Scheduling", () => {
  it("enforces zero password sharing, 100% proxy audit, and instant token kill upon role revocation", () => {
    const active = evaluateExecDelegateProxy(
      {
        tenantId: "tenant_exec_a",
        executiveUserId: "exec_ceo_01",
        delegateUserId: "ea_sarah_01",
        r22DelegateTupleId: "r22_tuple_exec_ea_01",
        roleRevoked: false,
        passwordSharingAttempted: false,
      },
      SECRET
    );
    expect(active.proxySessionActive).toBe(true);
    expect(active.zeroPasswordShareVerified).toBe(true);
    expect(active.auditedProxy100Pct).toBe(true);
    expect(active.activeDelegateTokenHash?.length).toBe(64);

    const revoked = evaluateExecDelegateProxy(
      {
        tenantId: "tenant_exec_a",
        executiveUserId: "exec_ceo_01",
        delegateUserId: "ea_sarah_01",
        r22DelegateTupleId: "r22_tuple_exec_ea_01",
        roleRevoked: true,
        passwordSharingAttempted: false,
      },
      SECRET
    );
    expect(revoked.proxySessionActive).toBe(false);
    expect(revoked.instantTokenKillExecuted).toBe(true);
    expect(revoked.activeDelegateTokenHash).toBeNull();
  });

  it("supports full authenticated CRUD lifecycle with idempotency and optimistic locking", async () => {
    const { handlers } = createExecDelegateHarness();
    const auth = bearerHeader("tenant_exec_a");

    const created = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/exec-delegate-proxy", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f60-ea-001",
        },
        body: JSON.stringify({
          executiveUserId: "exec_cfo_01",
          delegateUserId: "ea_alex_02",
          r22DelegateTupleId: "r22_tuple_cfo_02",
          brandedEaInboxEmail: "cfo-office@acme.example",
          r38DraftProposalSlots: ["2026-12-22T15:00:00Z", "2026-12-22T17:00:00Z"],
        }),
      })
    );
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const createdBody = (await created.json()) as { data: { id: string; payloadJson: string } };
    const payload = JSON.parse(createdBody.data.payloadJson) as {
      proxySessionActive: boolean;
      zeroPasswordShareVerified: boolean;
      auditedProxy100Pct: boolean;
    };
    expect(payload.proxySessionActive).toBe(true);
    expect(payload.zeroPasswordShareVerified).toBe(true);
    expect(payload.auditedProxy100Pct).toBe(true);

    const dedup = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/exec-delegate-proxy", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f60-ea-001",
        },
        body: JSON.stringify({
          executiveUserId: "exec_cfo_01",
          delegateUserId: "ea_alex_02",
          r22DelegateTupleId: "r22_tuple_cfo_02",
          brandedEaInboxEmail: "cfo-office@acme.example",
          r38DraftProposalSlots: ["2026-12-22T15:00:00Z"],
        }),
      })
    );
    expect(dedup.status).toBe(200);

    const conflict = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/exec-delegate-proxy", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({ id: createdBody.data.id, expectedVersion: 8, status: "REVOKED_TOKEN_KILLED" }),
      })
    );
    expect(conflict.status).toBe(409);

    const patched = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/exec-delegate-proxy", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({ id: createdBody.data.id, expectedVersion: 1, status: "REVOKED_TOKEN_KILLED" }),
      })
    );
    expect(patched.status).toBe(200);

    const deleted = await handlers.DELETE(
      new Request(`https://alcalen.test/api/v2/alcalen/exec-delegate-proxy?id=${createdBody.data.id}`, {
        method: "DELETE",
        headers: { authorization: auth },
      })
    );
    expect(deleted.status).toBe(200);
  });

  it("enforces 401 unauth, 403 cross-tenant isolation, and 400 Kahn DAG cycle guard", async () => {
    const { handlers } = createExecDelegateHarness();
    const unauth = await handlers.GET(new Request("https://alcalen.test/api/v2/alcalen/exec-delegate-proxy"));
    expect(unauth.status).toBe(401);

    const crossTenant = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/exec-delegate-proxy?tenantId=tenant_other", {
        headers: { authorization: bearerHeader("tenant_exec_a") },
      })
    );
    expect(crossTenant.status).toBe(403);

    const cycle = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/exec-delegate-proxy", {
        method: "POST",
        headers: {
          authorization: bearerHeader("tenant_exec_a"),
          "content-type": "application/json",
          "idempotency-key": "f60-cycle-001",
        },
        body: JSON.stringify({
          executiveUserId: "exec_a",
          delegateUserId: "ea_b",
          r22DelegateTupleId: "r22_cycle",
          brandedEaInboxEmail: "ea@acme.example",
          r38DraftProposalSlots: ["2026-12-23T10:00:00Z"],
          delegateNodes: ["exec_a", "ea_b"],
          delegateEdges: [
            { from: "exec_a", to: "ea_b" },
            { from: "ea_b", to: "exec_a" },
          ],
        }),
      })
    );
    expect(cycle.status).toBe(400);
  });
});
