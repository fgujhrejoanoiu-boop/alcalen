import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateModelDelegate,
  AlcalenStateRow,
  AlcalenUsageLedgerDelegate,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import { createOooAutoReassignHandoffPrismaRouteHandlers } from "./out_of_office_auto_reassign_handoff_prisma_repository";

const SIGNING_SECRET = "alcalen_f73_test_secret_32_bytes_minimum_length";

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

  const handlers = createOooAutoReassignHandoffPrismaRouteHandlers({
    prisma: { alcalenOooAutoReassignHandoffF73: delegate, alcalenUsageLedger: usageLedger },
    resolveAuth,
    signingSecret: SIGNING_SECRET,
  });

  return { handlers, ledger };
}

describe("R18-F73 Out-of-Office Auto-Reassign & Handoff Prisma Route", () => {
  it("executes full CRUD, OOO window & HMAC signature verification, and optimistic lock 409", async () => {
    const { handlers, ledger } = createTestDeps();
    const token = issueAlcalenBearerToken(
      { sub: "usr-73", tenantId: "tenant-73", roles: ["admin"] },
      SIGNING_SECRET
    );
    const body = {
      primaryHostUserId: "usr-primary-73",
      backupHostUserId: "usr-backup-73",
      oooStartIso: "2027-05-10T08:00:00.000Z",
      oooEndIso: "2027-05-12T08:00:00.000Z",
      affectedBookingCount: 5,
      handoffStrategy: "named_delegate",
      notifyInvitees: true,
      reasonCode: "pto",
    };

    const createRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/ooo-handoff", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-f73-001",
        },
        body: JSON.stringify(body),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { data: AlcalenStateRow };
    const payload = JSON.parse(created.data.payloadJson) as Record<string, unknown>;
    expect(payload.selfHandoffRejected).toBe(false);
    expect(payload.validWindow).toBe(true);
    expect(payload.oooDurationHours).toBe(48);
    expect(typeof payload.handoffDigest).toBe("string");
    expect(typeof payload.handoffSignature).toBe("string");
    expect(ledger).toHaveLength(1);

    const replayRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/ooo-handoff", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-f73-001",
        },
        body: JSON.stringify(body),
      })
    );
    expect(replayRes.status).toBe(200);

    const listRes = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/ooo-handoff", {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { data: AlcalenStateRow[] };
    expect(listed.data).toHaveLength(1);

    const patchRes = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/ooo-handoff", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: 1,
          status: "REASSIGNED",
          affectedBookingCount: 4,
        }),
      })
    );
    expect(patchRes.status).toBe(200);

    const staleRes = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/ooo-handoff", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 1, status: "COMPLETED" }),
      })
    );
    expect(staleRes.status).toBe(409);

    const delRes = await handlers.DELETE(
      new Request(`https://alcalen.test/api/v2/alcalen/ooo-handoff?id=${created.data.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(delRes.status).toBe(200);
  });

  it("flags self-handoff and invalid OOO windows in evaluated payload", async () => {
    const { handlers } = createTestDeps();
    const token = issueAlcalenBearerToken(
      { sub: "usr-73", tenantId: "tenant-73", roles: ["admin"] },
      SIGNING_SECRET
    );
    const res = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/ooo-handoff", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          primaryHostUserId: "usr-same-73",
          backupHostUserId: "usr-same-73",
          oooStartIso: "2027-05-12T08:00:00.000Z",
          oooEndIso: "2027-05-10T08:00:00.000Z",
          handoffStrategy: "queue_fallback",
          reasonCode: "sick_leave",
        }),
      })
    );
    expect(res.status).toBe(201);
    const created = (await res.json()) as { data: AlcalenStateRow };
    const payload = JSON.parse(created.data.payloadJson) as Record<string, unknown>;
    expect(payload.selfHandoffRejected).toBe(true);
    expect(payload.validWindow).toBe(false);
    expect(payload.oooDurationHours).toBe(0);
  });

  it("enforces 401 unauthenticated, 403 cross-tenant IDOR, and 400 DAG cycle rejection", async () => {
    const { handlers } = createTestDeps();
    const unauth = await handlers.GET(new Request("https://alcalen.test/api/v2/alcalen/ooo-handoff"));
    expect(unauth.status).toBe(401);

    const token = issueAlcalenBearerToken(
      { sub: "usr-73", tenantId: "tenant-73", roles: ["admin"] },
      SIGNING_SECRET
    );
    const idor = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/ooo-handoff?tenantId=tenant-other", {
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(idor.status).toBe(403);

    const cycleRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/ooo-handoff", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          primaryHostUserId: "usr-primary-73",
          backupHostUserId: "usr-backup-73",
          oooStartIso: "2027-05-10T08:00:00.000Z",
          oooEndIso: "2027-05-12T08:00:00.000Z",
          handoffNodes: ["hA", "hB"],
          handoffEdges: [
            { from: "hA", to: "hB" },
            { from: "hB", to: "hA" },
          ],
        }),
      })
    );
    expect(cycleRes.status).toBe(400);
  });
});
