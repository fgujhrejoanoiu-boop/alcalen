import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createSsoScimAuditPrismaRouteHandlers,
  mapScimGroupsToRebacTuples,
  type SsoScimAuditPrismaDeps,
} from "./sso_scim_audit_prisma_repository";

const SECRET = "alcalen-f27-sso-scim-immutable-audit-secret-2026-prod";

function createSsoHarness() {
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
      for (const r of rows) {
        if (
          r.id === where.id &&
          r.tenantId === where.tenantId &&
          (where.version === undefined || r.version === where.version) &&
          (where.deletedAt !== null || r.deletedAt === null)
        ) {
          Object.assign(r, data, { updatedAt: new Date() });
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
  const ledgerDelegate = {
    async create({ data }: { data: Omit<AlcalenUsageLedgerRow, "createdAt"> }) {
      const row: AlcalenUsageLedgerRow = { ...data, createdAt: new Date() };
      ledger.push(row);
      return row;
    },
    async findMany({ where }: { where: { tenantId: string; featureId?: string } }) {
      return ledger.filter(
        (l) =>
          l.tenantId === where.tenantId && (where.featureId === undefined || l.featureId === where.featureId)
      );
    },
  };
  const authPrisma = {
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
  };
  const deps: SsoScimAuditPrismaDeps = {
    prisma: {
      alcalenEnterpriseScimSyncF27: delegate,
      alcalenUsageLedger: ledgerDelegate,
    },
    resolveAuth: createDbAlcalenAuthResolver({ prisma: authPrisma, signingSecret: SECRET }),
    signingSecret: SECRET,
  };
  return { handlers: createSsoScimAuditPrismaRouteHandlers(deps), rows, ledger };
}

describe("R18-F27 SSO (SAML/OIDC), SCIM & Immutable Audit Log Prisma Route Handlers", () => {
  it("maps SCIM groups to deterministic R22 ReBAC tuples and verifies CRUD, idempotency, 409, and audit hash", async () => {
    const mapped = mapScimGroupsToRebacTuples("tenant-ent-27", [
      { externalGroupId: "grp-admins", rebacRelation: "admin", memberIds: ["u-2", "u-1"] },
    ]);
    expect(mapped.totalAssignments).toBe(2);
    expect(mapped.tuples[0]).toBe("tenant:tenant-ent-27#admin@user:u-1");

    const { handlers, ledger } = createSsoHarness();
    const token = issueAlcalenBearerToken(
      { sub: "admin-27", tenantId: "tenant-ent-27", roles: ["admin"] },
      SECRET
    );
    const headers = {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "idempotency-key": "scim-sync-27-key-1",
    };

    const createReq = new Request("https://alcalen.test/api/v2/alcalen/sso-scim-audit", {
      method: "POST",
      headers,
      body: JSON.stringify({
        protocol: "saml2",
        issuerUrl: "https://idp.acme.example/saml/metadata",
        scimDirectoryId: "scim-okta-prod",
        groupMappings: [
          { externalGroupId: "grp-eng", rebacRelation: "admin", memberIds: ["u-alice", "u-bob"] },
        ],
        propagationLatencyMs: 22,
      }),
    });
    const res1 = await handlers.POST(createReq);
    expect(res1.status).toBe(201);
    expect(res1.headers.get("cache-control")).toBe("no-store");
    const body1 = (await res1.json()) as {
      data: { id: string; version: number; payloadJson: string };
    };
    const parsed1 = JSON.parse(body1.data.payloadJson) as {
      slaCompliant: boolean;
      rebacTupleCount: number;
      immutableAuditHash: string;
    };
    expect(parsed1.slaCompliant).toBe(true);
    expect(parsed1.rebacTupleCount).toBe(2);
    expect(parsed1.immutableAuditHash).toHaveLength(64);
    expect(ledger.length).toBeGreaterThan(0);

    const replayRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/sso-scim-audit", {
        method: "POST",
        headers,
        body: JSON.stringify({
          protocol: "saml2",
          issuerUrl: "https://idp.acme.example/saml/metadata",
          scimDirectoryId: "scim-okta-prod",
          groupMappings: [
            { externalGroupId: "grp-eng", rebacRelation: "admin", memberIds: ["u-alice", "u-bob"] },
          ],
          propagationLatencyMs: 22,
        }),
      })
    );
    expect(replayRes.status).toBe(200);
    const replayBody = (await replayRes.json()) as { data: { id: string } };
    expect(replayBody.data.id).toBe(body1.data.id);

    const listRes = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/sso-scim-audit", {
        method: "GET",
        headers: { authorization: `Bearer ${token}` },
      })
    );
    expect(listRes.status).toBe(200);

    const patchOk = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/sso-scim-audit", {
        method: "PATCH",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ id: body1.data.id, expectedVersion: 1, status: "ACTIVE" }),
      })
    );
    expect(patchOk.status).toBe(200);

    const patchConflict = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/sso-scim-audit", {
        method: "PATCH",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ id: body1.data.id, expectedVersion: 1, status: "REVOKED" }),
      })
    );
    expect(patchConflict.status).toBe(409);

    const delRes = await handlers.DELETE(
      new Request(`https://alcalen.test/api/v2/alcalen/sso-scim-audit?id=${body1.data.id}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${token}` },
      })
    );
    expect(delRes.status).toBe(200);
  });

  it("rejects unauthenticated (401), cross-tenant IDOR (403), and DAG cycle (400)", async () => {
    const { handlers } = createSsoHarness();
    const unauth = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/sso-scim-audit", { method: "GET" })
    );
    expect(unauth.status).toBe(401);

    const token = issueAlcalenBearerToken(
      { sub: "admin-27", tenantId: "tenant-ent-27", roles: ["admin"] },
      SECRET
    );
    const idor = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/sso-scim-audit?tenantId=tenant-other", {
        method: "GET",
        headers: { authorization: `Bearer ${token}` },
      })
    );
    expect(idor.status).toBe(403);

    const cycleRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/sso-scim-audit", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          protocol: "oidc",
          issuerUrl: "https://idp.acme.example/oidc",
          scimDirectoryId: "scim-cycle",
          groupMappings: [{ externalGroupId: "g1", rebacRelation: "member", memberIds: ["u1"] }],
          syncNodes: ["a", "b"],
          syncEdges: [
            { from: "a", to: "b" },
            { from: "b", to: "a" },
          ],
        }),
      })
    );
    expect(cycleRes.status).toBe(400);
  });
});
