import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createNoShowCardHoldPrismaRouteHandlers,
  evaluateNoShowCardHoldPolicy,
  type NoShowCardHoldPrismaDeps,
} from "./no_show_card_hold_prisma_repository";

const SECRET = "alcalen-f48-no-show-card-hold-secret-2026-prod";
const BASE_URL = "https://alcalen.test/api/v2/alcalen/no-show-card-hold-auto-fee-engine";

function createNoShowHoldHarness() {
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
  const deps: NoShowCardHoldPrismaDeps = {
    prisma: {
      alcalenNoShowCardHoldF48: delegate,
      alcalenUsageLedger: ledgerDelegate,
    },
    resolveAuth: createDbAlcalenAuthResolver({ prisma: authPrisma, signingSecret: SECRET }),
    signingSecret: SECRET,
  };
  return { handlers: createNoShowCardHoldPrismaRouteHandlers(deps), rows, ledger };
}

describe("R18-F48 No-Show Card Hold & Auto-Fee Engine Prisma Route Handlers", () => {
  it("authorizes SetupIntent hold, computes SHA-256 digest & HMAC attestation, deduplicates idempotency, and handles PATCH/409/DELETE lifecycle", async () => {
    const futureIso = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const policy = evaluateNoShowCardHoldPolicy({
      authExpiresAtIso: futureIso,
      captureSuccessRatePct: 99.6,
      noShowRiskScore: 0.78,
      autoCaptureEnabled: true,
    });
    expect(policy.authExpired).toBe(false);
    expect(policy.reAuthReminderRequired).toBe(false);
    expect(policy.kpiCompliant).toBe(true);
    expect(policy.holdAction).toBe("AUTO_CAPTURE_FEE");
    expect(policy.pciScope).toBe("SAQ_A_TOKENIZED");

    const { handlers, ledger } = createNoShowHoldHarness();
    const token = issueAlcalenBearerToken(
      { sub: "admin-48", tenantId: "tenant-billing-48", roles: ["admin"] },
      SECRET
    );
    const headers = {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "idempotency-key": "hold-48-key-1",
    };

    const payload = {
      setupIntentId: "seti_1Q9abcXYZ12345",
      paymentMethodToken: "pm_1Q9tokSAQA67890",
      holdAmountCents: 7500,
      currency: "USD",
      noShowRiskScore: 0.78,
      captureSuccessRatePct: 99.6,
      authExpiresAtIso: futureIso,
      autoCaptureEnabled: true,
      bookingId: "bkg_99123",
      r20LedgerRef: "r20_ledger_0042",
    };

    const res1 = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      })
    );
    expect(res1.status).toBe(201);
    expect(res1.headers.get("cache-control")).toBe("no-store");

    const body1 = (await res1.json()) as { data: { id: string; payloadJson: string } };
    const parsed1 = JSON.parse(body1.data.payloadJson) as {
      setupIntentId: string;
      paymentMethodTokenFingerprint: string;
      holdAmountCents: number;
      currency: string;
      holdAction: string;
      kpiCompliant: boolean;
      reAuthReminderRequired: boolean;
      r20LedgerRef: string;
      pciScope: string;
      holdDigest: string;
      captureAttestation: string;
    };
    expect(parsed1.setupIntentId).toBe("seti_1Q9abcXYZ12345");
    expect(parsed1.paymentMethodTokenFingerprint).toHaveLength(16);
    expect(parsed1.holdAmountCents).toBe(7500);
    expect(parsed1.currency).toBe("USD");
    expect(parsed1.holdAction).toBe("AWAITING_AUTHORIZATION");
    expect(parsed1.kpiCompliant).toBe(true);
    expect(parsed1.reAuthReminderRequired).toBe(false);
    expect(parsed1.r20LedgerRef).toBe("r20_ledger_0042");
    expect(parsed1.pciScope).toBe("SAQ_A_TOKENIZED");
    expect(parsed1.holdDigest).toHaveLength(64);
    expect(parsed1.captureAttestation).toHaveLength(64);
    expect(body1.data.payloadJson).not.toContain("pm_1Q9tokSAQA67890");
    expect(ledger.length).toBeGreaterThan(0);

    const replay = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      })
    );
    expect(replay.status).toBe(200);
    expect(replay.headers.get("cache-control")).toBe("no-store");

    const patchOk = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ id: body1.data.id, expectedVersion: 1, status: "CANCELLED" }),
      })
    );
    expect(patchOk.status).toBe(200);
    expect(patchOk.headers.get("cache-control")).toBe("no-store");

    const patchConflict = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ id: body1.data.id, expectedVersion: 1, status: "REAUTH_PENDING" }),
      })
    );
    expect(patchConflict.status).toBe(409);

    const delRes = await handlers.DELETE(
      new Request(`${BASE_URL}?id=${body1.data.id}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${token}` },
      })
    );
    expect(delRes.status).toBe(200);
    expect(delRes.headers.get("cache-control")).toBe("no-store");
  });

  it("flags expired auth holds for R25 email re-auth reminder and enforces KPI threshold", async () => {
    const expiredIso = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const { handlers } = createNoShowHoldHarness();
    const token = issueAlcalenBearerToken(
      { sub: "operator-48", tenantId: "tenant-billing-48", roles: ["operator"] },
      SECRET
    );

    const res = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          setupIntentId: "seti_expired_12345",
          paymentMethodToken: "pm_expired_tok_67890",
          holdAmountCents: 5000,
          currency: "EUR",
          noShowRiskScore: 0.65,
          captureSuccessRatePct: 99.4,
          authExpiresAtIso: expiredIso,
          autoCaptureEnabled: true,
        }),
      })
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as { data: { payloadJson: string } };
    const parsed = JSON.parse(body.data.payloadJson) as {
      authExpired: boolean;
      reAuthReminderRequired: boolean;
      reAuthChannel: string | null;
      kpiCompliant: boolean;
      holdAction: string;
      autoCaptureRecommended: boolean;
    };
    expect(parsed.authExpired).toBe(true);
    expect(parsed.reAuthReminderRequired).toBe(true);
    expect(parsed.reAuthChannel).toBe("r25_email_reminder");
    expect(parsed.kpiCompliant).toBe(false);
    expect(parsed.holdAction).toBe("REAUTH_REQUIRED");
    expect(parsed.autoCaptureRecommended).toBe(false);
  });

  it("rejects raw PANs and CVVs under PCI SAQ-A validation (400)", async () => {
    const futureIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const { handlers } = createNoShowHoldHarness();
    const token = issueAlcalenBearerToken(
      { sub: "admin-48", tenantId: "tenant-billing-48", roles: ["admin"] },
      SECRET
    );

    const rawPanInputs = ["4242424242424242", "4242-4242-4242-4242", "4242 4242 4242 4242", "123", "1234"];
    for (const badToken of rawPanInputs) {
      const res = await handlers.POST(
        new Request(BASE_URL, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({
            setupIntentId: "seti_pci_guard_12345",
            paymentMethodToken: badToken,
            holdAmountCents: 2500,
            currency: "USD",
            noShowRiskScore: 0.4,
            authExpiresAtIso: futureIso,
          }),
        })
      );
      expect(res.status).toBe(400);
    }
  });

  it("rejects unauthenticated (401), cross-tenant IDOR (403), and DAG cycle (400)", async () => {
    const futureIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const { handlers } = createNoShowHoldHarness();

    const unauth = await handlers.GET(new Request(BASE_URL, { method: "GET" }));
    expect(unauth.status).toBe(401);

    const token = issueAlcalenBearerToken(
      { sub: "admin-48", tenantId: "tenant-billing-48", roles: ["admin"] },
      SECRET
    );
    const idor = await handlers.GET(
      new Request(`${BASE_URL}?tenantId=tenant-other`, {
        method: "GET",
        headers: { authorization: `Bearer ${token}` },
      })
    );
    expect(idor.status).toBe(403);

    const cycleRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          setupIntentId: "seti_cycle_guard_12345",
          paymentMethodToken: "pm_cycle_tok_67890",
          holdAmountCents: 4000,
          currency: "USD",
          noShowRiskScore: 0.5,
          authExpiresAtIso: futureIso,
          holdNodes: ["hold_auth", "fee_capture"],
          holdEdges: [
            { from: "hold_auth", to: "fee_capture" },
            { from: "fee_capture", to: "hold_auth" },
          ],
        }),
      })
    );
    expect(cycleRes.status).toBe(400);
  });
});
