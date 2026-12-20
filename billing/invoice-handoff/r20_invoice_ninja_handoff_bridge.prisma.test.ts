import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  buildInvoiceNinjaHandoffPlan,
  createInvoiceNinjaHandoffPrismaRouteHandlers,
  type InvoiceNinjaHandoffPrismaDeps,
} from "./invoice_ninja_handoff_prisma_repository";

const SECRET = "alcalen-f49-invoice-ninja-handoff-secret-2026-prod";

function createInvoiceHandoffHarness() {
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
  const deps: InvoiceNinjaHandoffPrismaDeps = {
    prisma: {
      alcalenInvoiceNinjaHandoffF49: delegate,
      alcalenUsageLedger: ledgerDelegate,
    },
    resolveAuth: createDbAlcalenAuthResolver({ prisma: authPrisma, signingSecret: SECRET }),
    signingSecret: SECRET,
  };
  return { handlers: createInvoiceNinjaHandoffPrismaRouteHandlers(deps), rows, ledger };
}

describe("R18-F49 R20 Invoice Ninja Handoff Bridge Prisma Route Handlers", () => {
  it("syncs a valid R20 draft with VAT validation, idempotency, 409 lock, PATCH, and DELETE lifecycle", async () => {
    const directPlan = buildInvoiceNinjaHandoffPlan(
      {
        bookingId: "bkg-49-unit",
        r20AccountId: "r20-acct-1",
        r26CrmContactId: "r26-crm-9",
        taxVatId: "DE123456789",
        currency: "EUR",
        r20Reachable: true,
        lineItems: [{ description: "Advisory Session", unitPriceCents: 25_000, quantity: 2 }],
      },
      "tenant-inv-49",
      SECRET,
      false
    );
    expect(directPlan.subtotalCents).toBe(50_000);
    expect(directPlan.deliveryState).toBe("DRAFT_SYNCED");
    expect(directPlan.outboxRetryTtlHours).toBe(72);
    expect(directPlan.zeroBillingOverlapVerified).toBe(true);
    expect(directPlan.syncedReceiptsRatePct).toBe(100);
    expect(directPlan.kpiCompliant).toBe(true);
    expect(directPlan.invoicePayloadDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(directPlan.webhookHandoffSignature).toMatch(/^[a-f0-9]{64}$/);

    const { handlers, ledger } = createInvoiceHandoffHarness();
    const token = issueAlcalenBearerToken(
      { sub: "admin-49", tenantId: "tenant-inv-49", roles: ["admin"] },
      SECRET
    );
    const headers = {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "idempotency-key": "inv-49-key-1",
    };

    const payload = {
      bookingId: "bkg-49-001",
      r20AccountId: "r20-acct-eu-42",
      r26CrmContactId: "r26-contact-88",
      taxVatId: "GB123456789",
      currency: "GBP",
      r20Reachable: true,
      lineItems: [
        { description: "Strategy Consultation", unitPriceCents: 15_000, quantity: 1 },
        { description: "Follow-up Workshop", unitPriceCents: 10_000, quantity: 2 },
      ],
    };

    const res1 = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/invoice-ninja-handoff", {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      })
    );
    expect(res1.status).toBe(201);
    expect(res1.headers.get("cache-control")).toBe("no-store");
    const body1 = (await res1.json()) as { data: { id: string; payloadJson: string } };
    const parsed1 = JSON.parse(body1.data.payloadJson) as {
      subtotalCents: number;
      deliveryState: string;
      outboxRetryTtlHours: number;
      zeroBillingOverlapVerified: boolean;
      syncedReceiptsRatePct: number;
      kpiCompliant: boolean;
      invoicePayloadDigest: string;
      webhookHandoffSignature: string;
    };
    expect(parsed1.subtotalCents).toBe(35_000);
    expect(parsed1.deliveryState).toBe("DRAFT_SYNCED");
    expect(parsed1.outboxRetryTtlHours).toBe(72);
    expect(parsed1.zeroBillingOverlapVerified).toBe(true);
    expect(parsed1.syncedReceiptsRatePct).toBe(100);
    expect(parsed1.kpiCompliant).toBe(true);
    expect(parsed1.invoicePayloadDigest).toHaveLength(64);
    expect(parsed1.webhookHandoffSignature).toHaveLength(64);
    expect(ledger.length).toBeGreaterThan(0);

    const replay = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/invoice-ninja-handoff", {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      })
    );
    expect(replay.status).toBe(200);

    const patchOk = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/invoice-ninja-handoff", {
        method: "PATCH",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ id: body1.data.id, expectedVersion: 1, status: "RECONCILED" }),
      })
    );
    expect(patchOk.status).toBe(200);

    const patchConflict = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/invoice-ninja-handoff", {
        method: "PATCH",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ id: body1.data.id, expectedVersion: 1, status: "CANCELLED" }),
      })
    );
    expect(patchConflict.status).toBe(409);

    const delRes = await handlers.DELETE(
      new Request(`https://alcalen.test/api/v2/alcalen/invoice-ninja-handoff?id=${body1.data.id}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${token}` },
      })
    );
    expect(delRes.status).toBe(200);
  });

  it("queues durable 72h outbox retry when R20 is unreachable", async () => {
    const { handlers } = createInvoiceHandoffHarness();
    const token = issueAlcalenBearerToken(
      { sub: "op-49", tenantId: "tenant-inv-49", roles: ["operator"] },
      SECRET
    );
    const res = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/r20-invoice-ninja-handoff-bridge", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          bookingId: "bkg-49-outage",
          r20AccountId: "r20-acct-outage",
          r26CrmContactId: "r26-crm-outage",
          taxVatId: "FRXX123456789",
          currency: "EUR",
          r20Reachable: false,
          lineItems: [{ description: "Retainer Fee", unitPriceCents: 40_000, quantity: 1 }],
        }),
      })
    );
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { data: { payloadJson: string } };
    const parsed = JSON.parse(body.data.payloadJson) as {
      deliveryState: string;
      outboxRetryTtlHours: number;
      zeroBillingOverlapVerified: boolean;
      syncedReceiptsRatePct: number;
      kpiCompliant: boolean;
    };
    expect(parsed.deliveryState).toBe("QUEUED_OUTBOX_72H");
    expect(parsed.outboxRetryTtlHours).toBe(72);
    expect(parsed.zeroBillingOverlapVerified).toBe(true);
    expect(parsed.syncedReceiptsRatePct).toBe(0);
    expect(parsed.kpiCompliant).toBe(false);
  });

  it("rejects invalid tax/VAT ID (400), unauthenticated (401), cross-tenant (403), and DAG cycle (400)", async () => {
    const { handlers } = createInvoiceHandoffHarness();
    const unauth = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/invoice-ninja-handoff", { method: "GET" })
    );
    expect(unauth.status).toBe(401);

    const token = issueAlcalenBearerToken(
      { sub: "admin-49", tenantId: "tenant-inv-49", roles: ["admin"] },
      SECRET
    );
    const idor = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/invoice-ninja-handoff?tenantId=tenant-other", {
        method: "GET",
        headers: { authorization: `Bearer ${token}` },
      })
    );
    expect(idor.status).toBe(403);

    const invalidVat = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/invoice-ninja-handoff", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          bookingId: "bkg-49-bad-vat",
          r20AccountId: "r20-acct-1",
          r26CrmContactId: "r26-crm-1",
          taxVatId: "invalid-vat",
          lineItems: [{ description: "Setup", unitPriceCents: 5_000, quantity: 1 }],
        }),
      })
    );
    expect(invalidVat.status).toBe(400);

    const cycleRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/invoice-ninja-handoff", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          bookingId: "bkg-49-cycle",
          r20AccountId: "r20-acct-1",
          r26CrmContactId: "r26-crm-1",
          taxVatId: "DE987654321",
          lineItems: [{ description: "Setup", unitPriceCents: 5_000, quantity: 1 }],
          handoffNodes: ["draft", "ledger"],
          handoffEdges: [
            { from: "draft", to: "ledger" },
            { from: "ledger", to: "draft" },
          ],
        }),
      })
    );
    expect(cycleRes.status).toBe(400);
  });
});
