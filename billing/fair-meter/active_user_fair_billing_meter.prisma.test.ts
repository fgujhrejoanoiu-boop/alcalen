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
import { createActiveUserFairBillingPrismaRouteHandlers } from "./active_user_fair_billing_meter_prisma_repository";

const SIGNING_SECRET = "alcalen_f74_test_secret_32_bytes_minimum_length";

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

  const handlers = createActiveUserFairBillingPrismaRouteHandlers({
    prisma: { alcalenActiveUserFairBillingF74: delegate, alcalenUsageLedger: usageLedger },
    resolveAuth,
    signingSecret: SIGNING_SECRET,
  });

  return { handlers, ledger };
}

describe("R18-F74 Active-User Fair Billing Meter Prisma Route", () => {
  it("executes full CRUD, fair-credit calculation, HMAC attestation, and optimistic lock 409", async () => {
    const { handlers, ledger } = createTestDeps();
    const token = issueAlcalenBearerToken(
      { sub: "usr-74", tenantId: "tenant-74", roles: ["admin"] },
      SIGNING_SECRET
    );
    const body = {
      billingPeriod: "2027-04",
      provisionedSeats: 10,
      activeHostSeats: 6,
      inactiveAutoCreditEnabled: true,
      unitPriceCents: 1500,
      currency: "USD",
      prorationDaysRatio: 1,
    };

    const createRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/fair-billing-meter", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-f74-001",
        },
        body: JSON.stringify(body),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { data: AlcalenStateRow };
    const payload = JSON.parse(created.data.payloadJson) as Record<string, unknown>;
    expect(payload.billableSeats).toBe(6);
    expect(payload.grossAmountCents).toBe(15000);
    expect(payload.fairCreditCents).toBe(6000);
    expect(payload.netBillableCents).toBe(9000);
    expect(typeof payload.meterDigest).toBe("string");
    const expectedSig = createHmac("sha256", SIGNING_SECRET)
      .update(payload.meterDigest as string)
      .digest("hex");
    expect(payload.billingAttestationSignature).toBe(expectedSig);
    expect(ledger).toHaveLength(1);

    const replayRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/fair-billing-meter", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-f74-001",
        },
        body: JSON.stringify(body),
      })
    );
    expect(replayRes.status).toBe(200);

    const listRes = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/fair-billing-meter", {
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { data: AlcalenStateRow[] };
    expect(listed.data).toHaveLength(1);

    const patchRes = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/fair-billing-meter", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: 1,
          status: "CREDITED",
          activeHostSeats: 5,
        }),
      })
    );
    expect(patchRes.status).toBe(200);
    const updatedInvoice = JSON.parse((await patchRes.clone().json()).data.payloadJson);
    expect(updatedInvoice).toMatchObject({ billableSeats: 5, netBillableCents: 7500, fairCreditCents: 7500 });

    const staleRes = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/fair-billing-meter", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 1, status: "FINALIZED" }),
      })
    );
    expect(staleRes.status).toBe(409);

    const delRes = await handlers.DELETE(
      new Request(`https://alcalen.test/api/v2/alcalen/fair-billing-meter?id=${created.data.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(delRes.status).toBe(200);
  });

  it("bills full provisioned seats when inactiveAutoCreditEnabled is false", async () => {
    const { handlers } = createTestDeps();
    const token = issueAlcalenBearerToken(
      { sub: "usr-74", tenantId: "tenant-74", roles: ["admin"] },
      SIGNING_SECRET
    );
    const res = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/fair-billing-meter", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          billingPeriod: "2027-05",
          provisionedSeats: 10,
          activeHostSeats: 4,
          inactiveAutoCreditEnabled: false,
          unitPriceCents: 2000,
          currency: "EUR",
          prorationDaysRatio: 0.5,
        }),
      })
    );
    expect(res.status).toBe(201);
    const created = (await res.json()) as { data: AlcalenStateRow };
    const payload = JSON.parse(created.data.payloadJson) as Record<string, unknown>;
    expect(payload.billableSeats).toBe(10);
    expect(payload.grossAmountCents).toBe(10000);
    expect(payload.fairCreditCents).toBe(0);
    expect(payload.netBillableCents).toBe(10000);
  });

  it("enforces 401 unauthenticated, 403 cross-tenant IDOR, and 400 DAG cycle rejection", async () => {
    const { handlers } = createTestDeps();
    const unauth = await handlers.GET(new Request("https://alcalen.test/api/v2/alcalen/fair-billing-meter"));
    expect(unauth.status).toBe(401);

    const token = issueAlcalenBearerToken(
      { sub: "usr-74", tenantId: "tenant-74", roles: ["admin"] },
      SIGNING_SECRET
    );
    const idor = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/fair-billing-meter?tenantId=tenant-other", {
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(idor.status).toBe(403);

    const cycleRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/fair-billing-meter", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          billingPeriod: "2027-04",
          provisionedSeats: 5,
          activeHostSeats: 3,
          meterNodes: ["mA", "mB"],
          meterEdges: [
            { from: "mA", to: "mB" },
            { from: "mB", to: "mA" },
          ],
        }),
      })
    );
    expect(cycleRes.status).toBe(400);
  });
});
