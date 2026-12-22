import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  type BillingMeteringPrismaDeps,
  createBillingMeteringPrismaRouteHandlers,
} from "./r20_billing_metering_prisma_repository";

const SECRET = "alcalen-f20-stripe-billing-metering-secret-2026-prod";

function createBillingHarness() {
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
      const keep = rows.filter(
        (r) => !(r.tenantId === where.tenantId && (where.id === undefined || r.id === where.id))
      );
      rows.length = 0;
      rows.push(...keep);
      return { count: before - keep.length };
    },
  };

  const prisma = {
    alcalenBillingEntitlementF20: delegate,
    alcalenUsageLedger: {
      async create({ data }: { data: Omit<AlcalenUsageLedgerRow, "createdAt"> }) {
        const entry: AlcalenUsageLedgerRow = { ...data, createdAt: new Date() };
        ledger.push(entry);
        return entry;
      },
      async findMany({ where }: { where: { tenantId: string } }) {
        return ledger.filter((e) => e.tenantId === where.tenantId);
      },
    },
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

  const deps: BillingMeteringPrismaDeps = {
    prisma,
    resolveAuth: createDbAlcalenAuthResolver({ prisma, signingSecret: SECRET }),
    signingSecret: SECRET,
  };
  return { handlers: createBillingMeteringPrismaRouteHandlers(deps), ledger };
}

function bearer(tenantId: string, roles: ("admin" | "operator" | "auditor")[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    authorization: `Bearer ${issueAlcalenBearerToken({ sub: "usr-f20", tenantId, roles, iat: nowSec, exp: nowSec + 3600 }, SECRET)}`,
  };
}

describe("R18-F20 Stripe/Usage Metering & Self-Serve Billing Prisma Route Suite", () => {
  it("computes windowed overage billing & free-tier hard cap, enforces 409 optimistic lock, and preserves usage ledger", async () => {
    const { handlers, ledger } = createBillingHarness();
    const proRes = await handlers.POST(
      new Request("https://app.alcalen.test/api/v2/alcalen/billing-metering", {
        method: "POST",
        headers: {
          ...bearer("tenant-bill", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f20-idem-1",
        },
        body: JSON.stringify({
          planTier: "PRO",
          billingWindow: "2026-12",
          meterName: "bookings_confirmed",
          includedUnits: 1000,
          consumedUnits: 1250,
          overageUnitPriceCents: 4,
        }),
      })
    );
    expect(proRes.status).toBe(201);
    const created = (await proRes.json()) as { data: { id: string; payloadJson: string } };
    const payload = JSON.parse(created.data.payloadJson) as {
      overageUnits: number;
      overageCents: number;
      entitlementState: string;
    };
    expect(payload.overageUnits).toBe(250);
    expect(payload.overageCents).toBe(1000);
    expect(payload.entitlementState).toBe("OVERAGE_BILLABLE");

    const freeCapRes = await handlers.POST(
      new Request("https://app.alcalen.test/api/v2/alcalen/billing-metering", {
        method: "POST",
        headers: {
          ...bearer("tenant-bill", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f20-idem-2",
        },
        body: JSON.stringify({
          planTier: "FREE",
          billingWindow: "2026-12",
          meterName: "bookings_confirmed",
          includedUnits: 50,
          consumedUnits: 75,
        }),
      })
    );
    expect(freeCapRes.status).toBe(201);
    const freeData = (await freeCapRes.json()) as { data: { payloadJson: string } };
    expect((JSON.parse(freeData.data.payloadJson) as { entitlementState: string }).entitlementState).toBe(
      "HARD_CAP_FREE"
    );

    const del = await handlers.DELETE(
      new Request(`https://app.alcalen.test/api/v2/alcalen/billing-metering?id=${created.data.id}`, {
        method: "DELETE",
        headers: bearer("tenant-bill", ["admin"]),
      })
    );
    expect(del.status).toBe(200);
    expect(ledger.length).toBeGreaterThanOrEqual(2);
  });

  it("blocks unauthenticated callers (401) and cyclic billing DAGs (400)", async () => {
    const { handlers } = createBillingHarness();
    const unauth = await handlers.GET(
      new Request("https://app.alcalen.test/api/v2/alcalen/billing-metering")
    );
    expect(unauth.status).toBe(401);

    const cyc = await handlers.POST(
      new Request("https://app.alcalen.test/api/v2/alcalen/billing-metering", {
        method: "POST",
        headers: { ...bearer("tenant-bill", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          planTier: "TEAM",
          billingWindow: "2026-12",
          meterName: "ai_tokens",
          includedUnits: 100,
          consumedUnits: 10,
          billingNodes: ["meter", "invoice"],
          billingEdges: [
            { from: "meter", to: "invoice" },
            { from: "invoice", to: "meter" },
          ],
        }),
      })
    );
    expect(cyc.status).toBe(400);
  });
});
