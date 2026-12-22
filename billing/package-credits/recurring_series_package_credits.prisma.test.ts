import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createRecurringPackageCreditPrismaRouteHandlers,
  evaluatePackageCreditLedger,
  type RecurringPackageCreditPrismaDeps,
} from "./recurring_package_credit_prisma_repository";

const SECRET = "alcalen-f57-recurring-package-credits-secret-2026-prod";

function createPackageCreditHarness() {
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
    alcalenRecurringPackageCreditF57: delegate,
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
  const deps: RecurringPackageCreditPrismaDeps = {
    prisma,
    resolveAuth,
    signingSecret: SECRET,
    lockCreditHistory: async (tenantId, packageId) =>
      rows.filter(
        (row) =>
          row.tenantId === tenantId &&
          JSON.parse(row.payloadJson).packageId === packageId &&
          JSON.parse(row.payloadJson).ledgerAction === "REDEEM_SERIES_SESSIONS"
      ),
  };
  return { handlers: createRecurringPackageCreditPrismaRouteHandlers(deps), rows, ledger };
}

function bearerHeader(tenantId: string, role: "admin" | "operator" = "admin"): string {
  return `Bearer ${issueAlcalenBearerToken({ sub: "usr_f57", tenantId, roles: [role] }, SECRET)}`;
}

describe("R18-F57 Recurring Series & Package Credits", () => {
  it("evaluates valid RRULE redemption, IANA DST anchoring, 0 over-redeemed invariant, and expiry", () => {
    const valid = evaluatePackageCreditLedger({
      totalCredits: 12,
      redeemedCredits: 4,
      requestedSessions: 3,
      rrule: "FREQ=WEEKLY;BYDAY=TU,TH;COUNT=3",
      ianaTimezone: "America/New_York",
      expiresAtIso: "2027-06-30T23:59:59Z",
      nowMs: Date.parse("2026-12-19T00:00:00Z"),
    });
    expect(valid.ledgerAction).toBe("REDEEM_SERIES_SESSIONS");
    expect(valid.overRedemptionBlocked).toBe(false);
    expect(valid.overRedeemedCount).toBe(0);
    expect(valid.remainingCredits).toBe(8);
    expect(valid.projectedRemainingCredits).toBe(5);
    expect(valid.ianaAnchorRuleApplied).toBe(true);
    expect(valid.anchoredTimezone).toBe("America/New_York");
    expect(valid.packageExpired).toBe(false);

    const blocked = evaluatePackageCreditLedger({
      totalCredits: 10,
      redeemedCredits: 8,
      requestedSessions: 4,
      rrule: "FREQ=WEEKLY;COUNT=4",
      ianaTimezone: "Europe/Berlin",
      nowMs: Date.parse("2026-12-19T00:00:00Z"),
    });
    expect(blocked.ledgerAction).toBe("BLOCK_OVER_REDEMPTION");
    expect(blocked.overRedemptionBlocked).toBe(true);
    expect(blocked.overRedeemedCount).toBe(0);
    expect(blocked.remainingCredits).toBe(2);
    expect(blocked.projectedRemainingCredits).toBe(2);

    const expired = evaluatePackageCreditLedger({
      totalCredits: 10,
      redeemedCredits: 2,
      requestedSessions: 2,
      rrule: "FREQ=MONTHLY;COUNT=2",
      ianaTimezone: "Asia/Tokyo",
      expiresAtIso: "2026-12-01T00:00:00Z",
      nowMs: Date.parse("2026-12-19T00:00:00Z"),
    });
    expect(expired.ledgerAction).toBe("BLOCK_EXPIRED_PACKAGE");
    expect(expired.packageExpired).toBe(true);
    expect(expired.overRedeemedCount).toBe(0);
  });

  it("supports full authenticated CRUD lifecycle with idempotency, digests, and optimistic locking", async () => {
    const { handlers } = createPackageCreditHarness();
    const auth = bearerHeader("tenant_credits_a");

    const created = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/recurring-series-package-credits", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f57-pkg-001",
        },
        body: JSON.stringify({
          packageId: "pkg_coaching_12",
          clientId: "cli_acme_01",
          totalCredits: 12,
          redeemedCredits: 2,
          requestedSessions: 4,
          rrule: "FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4",
          ianaTimezone: "America/Los_Angeles",
          expiresAtIso: "2027-12-31T23:59:59Z",
          r20InvoiceRef: "r20_inv_9001",
          r26ContactId: "r26_contact_42",
        }),
      })
    );
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const createdBody = (await created.json()) as { data: { id: string; payloadJson: string } };
    const payload = JSON.parse(createdBody.data.payloadJson) as {
      ledgerAction: string;
      overRedemptionBlocked: boolean;
      overRedeemedCount: number;
      remainingCredits: number;
      projectedRemainingCredits: number;
      ianaAnchorRuleApplied: boolean;
      auditDigest: string;
      ledgerAttestation: string;
    };
    expect(payload.ledgerAction).toBe("REDEEM_SERIES_SESSIONS");
    expect(payload.overRedemptionBlocked).toBe(false);
    expect(payload.overRedeemedCount).toBe(0);
    expect(payload.remainingCredits).toBe(10);
    expect(payload.projectedRemainingCredits).toBe(6);
    expect(payload.ianaAnchorRuleApplied).toBe(true);
    expect(payload.auditDigest.length).toBe(64);
    expect(payload.ledgerAttestation.length).toBe(64);

    const overRedeem = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/recurring-series-package-credits", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f57-pkg-over-001",
        },
        body: JSON.stringify({
          packageId: "pkg_coaching_12",
          clientId: "cli_acme_01",
          totalCredits: 12,
          redeemedCredits: 10,
          requestedSessions: 5,
          rrule: "FREQ=WEEKLY;COUNT=5",
          ianaTimezone: "America/Los_Angeles",
        }),
      })
    );
    expect(overRedeem.status).toBe(201);
    expect(overRedeem.headers.get("cache-control")).toBe("no-store");
    const overBody = (await overRedeem.json()) as { data: { payloadJson: string } };
    const overPayload = JSON.parse(overBody.data.payloadJson) as {
      overRedemptionBlocked: boolean;
      overRedeemedCount: number;
      remainingCredits: number;
      ledgerAction: string;
    };
    expect(overPayload.overRedemptionBlocked).toBe(true);
    expect(overPayload.overRedeemedCount).toBe(0);
    expect(overPayload.remainingCredits).toBe(2);
    expect(overPayload.ledgerAction).toBe("BLOCK_OVER_REDEMPTION");

    const dedup = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/recurring-series-package-credits", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f57-pkg-001",
        },
        body: JSON.stringify({
          packageId: "pkg_coaching_12",
          clientId: "cli_acme_01",
          totalCredits: 12,
          redeemedCredits: 2,
          requestedSessions: 4,
          rrule: "FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4",
          ianaTimezone: "America/Los_Angeles",
        }),
      })
    );
    expect(dedup.status).toBe(200);

    const conflict = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/recurring-series-package-credits", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({ id: createdBody.data.id, expectedVersion: 9, status: "ACTIVE" }),
      })
    );
    expect(conflict.status).toBe(409);

    const patched = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/recurring-series-package-credits", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({ id: createdBody.data.id, expectedVersion: 1, status: "ACTIVE" }),
      })
    );
    expect(patched.status).toBe(200);

    const deleted = await handlers.DELETE(
      new Request(
        `https://alcalen.test/api/v2/alcalen/recurring-series-package-credits?id=${createdBody.data.id}`,
        {
          method: "DELETE",
          headers: { authorization: auth },
        }
      )
    );
    expect(deleted.status).toBe(200);
  });

  it("enforces 401 unauth, 403 cross-tenant isolation, and 400 Kahn DAG cycle guard", async () => {
    const { handlers } = createPackageCreditHarness();
    const unauth = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/recurring-series-package-credits")
    );
    expect(unauth.status).toBe(401);

    const crossTenant = await handlers.GET(
      new Request(
        "https://alcalen.test/api/v2/alcalen/recurring-series-package-credits?tenantId=tenant_other",
        {
          headers: { authorization: bearerHeader("tenant_credits_a") },
        }
      )
    );
    expect(crossTenant.status).toBe(403);

    const cycle = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/recurring-series-package-credits", {
        method: "POST",
        headers: {
          authorization: bearerHeader("tenant_credits_a"),
          "content-type": "application/json",
          "idempotency-key": "f57-cycle-001",
        },
        body: JSON.stringify({
          packageId: "pkg_cycle",
          clientId: "cli_cycle",
          totalCredits: 5,
          redeemedCredits: 0,
          requestedSessions: 2,
          rrule: "FREQ=WEEKLY;COUNT=2",
          ianaTimezone: "UTC",
          seriesNodes: ["session_1", "session_2"],
          seriesEdges: [
            { from: "session_1", to: "session_2" },
            { from: "session_2", to: "session_1" },
          ],
        }),
      })
    );
    expect(cycle.status).toBe(400);
  });
});
