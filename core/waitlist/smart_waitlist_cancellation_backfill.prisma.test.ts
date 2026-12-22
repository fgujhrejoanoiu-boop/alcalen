import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createSmartWaitlistBackfillPrismaRouteHandlers,
  rankWaitlistBackfillCandidates,
  type SmartWaitlistBackfillPrismaDeps,
} from "./smart_waitlist_backfill_prisma_repository";

const SECRET = "alcalen-f54-smart-waitlist-backfill-secret-2026-prod";

function createWaitlistHarness() {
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
    alcalenSmartWaitlistBackfillF54: delegate,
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
  const deps: SmartWaitlistBackfillPrismaDeps = {
    prisma,
    resolveAuth,
    signingSecret: SECRET,
    reserveSlot: async (tenantId, slot) =>
      !rows.some(
        (row) =>
          row.tenantId === tenantId &&
          row.status === "CLAIMED" &&
          !row.deletedAt &&
          JSON.parse(row.payloadJson).cancelledSlotId === slot
      ),
  };
  return { handlers: createSmartWaitlistBackfillPrismaRouteHandlers(deps), rows, ledger };
}

function bearerHeader(tenantId: string, role: "admin" | "operator" = "admin"): string {
  return `Bearer ${issueAlcalenBearerToken({ sub: "usr_f54", tenantId, roles: [role] }, SECRET)}`;
}

describe("R18-F54 Smart Waitlist & Cancellation Backfill", () => {
  it("ranks eligible entries via R38 priority score, enforces SMS opt-in consent, and computes atomic HMAC lock token", () => {
    const plan = rankWaitlistBackfillCandidates(
      "slot_cancelled_101",
      [
        { contactId: "cnt_low", priorityScore: 42, smsOptInConsent: true, emailOptInConsent: true },
        { contactId: "cnt_no_sms", priorityScore: 98, smsOptInConsent: false, emailOptInConsent: true },
        { contactId: "cnt_vip", priorityScore: 95, smsOptInConsent: true, emailOptInConsent: true },
        {
          contactId: "cnt_unsubscribed",
          priorityScore: 99,
          smsOptInConsent: false,
          emailOptInConsent: false,
        },
      ],
      SECRET,
      24
    );

    expect(plan.rankedCandidates.map((c) => c.contactId)).toEqual(["cnt_no_sms", "cnt_vip", "cnt_low"]);
    expect(plan.smsEligibleContactIds).toEqual(["cnt_vip", "cnt_low"]);
    expect(plan.smsExcludedContactIds).toEqual(["cnt_no_sms", "cnt_unsubscribed"]);
    expect(plan.topCandidateContactId).toBe("cnt_no_sms");
    expect(plan.atomicClaimLockToken).toMatch(/^[a-f0-9]{64}$/);
    expect(plan.slaWithin60sClaim).toBe(true);
    expect(plan.consentEnforced).toBe(true);
    expect(plan.r38ScorerApplied).toBe(false);

    const replay = rankWaitlistBackfillCandidates(
      "slot_cancelled_101",
      [
        { contactId: "cnt_low", priorityScore: 42, smsOptInConsent: true, emailOptInConsent: true },
        { contactId: "cnt_no_sms", priorityScore: 98, smsOptInConsent: false, emailOptInConsent: true },
        { contactId: "cnt_vip", priorityScore: 95, smsOptInConsent: true, emailOptInConsent: true },
        {
          contactId: "cnt_unsubscribed",
          priorityScore: 99,
          smsOptInConsent: false,
          emailOptInConsent: false,
        },
      ],
      SECRET,
      24
    );
    expect(replay.atomicClaimLockToken).toBe(plan.atomicClaimLockToken);

    const breached = rankWaitlistBackfillCandidates(
      "slot_cancelled_102",
      [{ contactId: "cnt_late", priorityScore: 70, smsOptInConsent: true, emailOptInConsent: true }],
      SECRET,
      75
    );
    expect(breached.slaWithin60sClaim).toBe(false);
  });

  it("supports full authenticated CRUD lifecycle with SMS consent filtering, atomic lock token, idempotency, and optimistic locking", async () => {
    const { handlers } = createWaitlistHarness();
    const auth = bearerHeader("tenant_waitlist_a");

    const createReq = new Request("https://alcalen.test/api/v2/alcalen/smart-waitlist-backfill", {
      method: "POST",
      headers: {
        authorization: auth,
        "content-type": "application/json",
        "idempotency-key": "f54-waitlist-001",
      },
      body: JSON.stringify({
        cancelledSlotId: "slot_2026_12_19_0900",
        claimLatencySec: 14,
        waitlistEntries: [
          { contactId: "cnt_alpha", priorityScore: 88, smsOptInConsent: true, emailOptInConsent: true },
          { contactId: "cnt_beta", priorityScore: 92, smsOptInConsent: false, emailOptInConsent: true },
          { contactId: "cnt_gamma", priorityScore: 76, smsOptInConsent: true, emailOptInConsent: false },
        ],
      }),
    });
    const created = await handlers.POST(createReq);
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const createdBody = (await created.json()) as {
      data: { id: string; version: number; payloadJson: string };
    };
    const parsedPayload = JSON.parse(createdBody.data.payloadJson) as {
      smsEligibleContactIds: string[];
      smsExcludedContactIds: string[];
      atomicClaimLockToken: string;
      slaWithin60sClaim: boolean;
      r38ScorerApplied: boolean;
      consentEnforced: boolean;
      r03WebhookTopic: string;
    };
    expect(parsedPayload.smsEligibleContactIds).toEqual(["cnt_alpha", "cnt_gamma"]);
    expect(parsedPayload.smsExcludedContactIds).toEqual(["cnt_beta"]);
    expect(parsedPayload.atomicClaimLockToken).toMatch(/^[a-f0-9]{64}$/);
    expect(parsedPayload.slaWithin60sClaim).toBe(true);
    expect(parsedPayload.r38ScorerApplied).toBe(false);
    expect(parsedPayload.consentEnforced).toBe(true);
    expect(parsedPayload.r03WebhookTopic).toBe("r03.waitlist.backfill.v1");

    const dedup = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/smart-waitlist-backfill", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f54-waitlist-001",
        },
        body: JSON.stringify({
          cancelledSlotId: "slot_2026_12_19_0900",
          claimLatencySec: 14,
          waitlistEntries: [
            { contactId: "cnt_alpha", priorityScore: 88, smsOptInConsent: true, emailOptInConsent: true },
          ],
        }),
      })
    );
    expect(dedup.status).toBe(200);

    const conflict = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/smart-waitlist-backfill", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({ id: createdBody.data.id, expectedVersion: 99, status: "CLAIMED" }),
      })
    );
    expect(conflict.status).toBe(409);

    const claim = (version: number, contact: string) =>
      handlers.PATCH(
        new Request("https://alcalen.test/api/v2/alcalen/smart-waitlist-backfill", {
          method: "PATCH",
          headers: { authorization: auth, "content-type": "application/json" },
          body: JSON.stringify({
            id: createdBody.data.id,
            expectedVersion: version,
            status: "CLAIMED",
            claimedByContactId: contact,
          }),
        })
      );
    expect((await claim(1, "foreign")).status).toBe(409);
    const patched = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/smart-waitlist-backfill", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({
          id: createdBody.data.id,
          expectedVersion: 1,
          status: "CLAIMED",
          claimedByContactId: "cnt_alpha",
          claimLatencySec: 19,
        }),
      })
    );
    expect(patched.status).toBe(200);
    expect((await claim(2, "cnt_beta")).status).toBe(409);

    const listed = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/smart-waitlist-backfill", {
        method: "GET",
        headers: { authorization: auth },
      })
    );
    expect(listed.status).toBe(200);

    const deleted = await handlers.DELETE(
      new Request(`https://alcalen.test/api/v2/alcalen/smart-waitlist-backfill?id=${createdBody.data.id}`, {
        method: "DELETE",
        headers: { authorization: auth },
      })
    );
    expect(deleted.status).toBe(200);
  });

  it("enforces 401 unauth, 403 cross-tenant isolation, and 400 Kahn DAG cycle guard", async () => {
    const { handlers } = createWaitlistHarness();
    const unauth = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/smart-waitlist-backfill")
    );
    expect(unauth.status).toBe(401);

    const crossTenant = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/smart-waitlist-backfill?tenantId=tenant_other", {
        headers: { authorization: bearerHeader("tenant_waitlist_a") },
      })
    );
    expect(crossTenant.status).toBe(403);

    const cycle = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/smart-waitlist-backfill", {
        method: "POST",
        headers: {
          authorization: bearerHeader("tenant_waitlist_a"),
          "content-type": "application/json",
          "idempotency-key": "f54-cycle-001",
        },
        body: JSON.stringify({
          cancelledSlotId: "slot_cycle_01",
          waitlistEntries: [
            { contactId: "cnt_1", priorityScore: 50, smsOptInConsent: true, emailOptInConsent: true },
          ],
          waitlistNodes: ["tier_vip", "tier_std"],
          waitlistEdges: [
            { from: "tier_vip", to: "tier_std" },
            { from: "tier_std", to: "tier_vip" },
          ],
        }),
      })
    );
    expect(cycle.status).toBe(400);
  });
});
