import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  BOOKING_SHIELD_CONTRACT_VERSION,
  createSpamBotBookingShieldPrismaRouteHandlers,
  evaluateBookingShieldRisk,
  type SpamBotBookingShieldPrismaDeps,
} from "./spam_fake_email_bot_booking_shield_prisma_repository";

const SECRET = "alcalen-f63-booking-shield-secret-2026-prod";

function createBookingShieldHarness() {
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
    alcalenSpamBotBookingShieldF63: delegate,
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
  const deps: SpamBotBookingShieldPrismaDeps = { prisma, resolveAuth, signingSecret: SECRET };
  return { handlers: createSpamBotBookingShieldPrismaRouteHandlers(deps), rows, ledger };
}

function bearerHeader(tenantId: string, role: "admin" | "operator" = "admin"): string {
  return `Bearer ${issueAlcalenBearerToken({ sub: "usr_f63", tenantId, roles: [role] }, SECRET)}`;
}

describe("R18-F63 Spam, Fake-Email & Bot Booking Shield", () => {
  it("scores clean requests as ALLOW, suspicious as CHALLENGE, and disposable/bot hits as BLOCK with HMAC proof", () => {
    const clean = evaluateBookingShieldRisk({
      tenantId: "tenant_sec_a",
      bookingAttemptId: "att_clean_01",
      inviteeEmail: "alice@enterprise.example",
      clientIpHash: "iphash_9f86d081",
      disposableDomainDetected: false,
      mxRecordValid: true,
      turnstileScore: 0.96,
      velocityPerMinute: 1,
      honeypotTriggered: false,
      signingSecret: SECRET,
    });
    expect(clean.verdict).toBe("ALLOW");
    expect(clean.riskScore).toBeLessThan(35);
    expect(clean.emailDomainHash.length).toBe(64);
    expect(clean.shieldProofDigest.length).toBe(64);
    expect(clean.zeroPiiAuditSummary).not.toContain("alice@enterprise.example");

    const challenge = evaluateBookingShieldRisk({
      tenantId: "tenant_sec_a",
      bookingAttemptId: "att_chal_01",
      inviteeEmail: "bob@startup.example",
      clientIpHash: "iphash_22334455",
      disposableDomainDetected: false,
      mxRecordValid: true,
      turnstileScore: 0.35,
      velocityPerMinute: 6,
      honeypotTriggered: false,
      signingSecret: SECRET,
    });
    expect(challenge.verdict).toBe("CHALLENGE");
    expect(challenge.riskScore).toBeGreaterThanOrEqual(35);
    expect(challenge.riskScore).toBeLessThan(70);

    const blocked = evaluateBookingShieldRisk({
      tenantId: "tenant_sec_a",
      bookingAttemptId: "att_bot_01",
      inviteeEmail: "spammer@mailinator.example",
      clientIpHash: "iphash_deadbeef",
      disposableDomainDetected: true,
      mxRecordValid: false,
      turnstileScore: 0.08,
      velocityPerMinute: 14,
      honeypotTriggered: true,
      signingSecret: SECRET,
    });
    expect(blocked.verdict).toBe("BLOCK");
    expect(blocked.riskScore).toBe(100);
    expect(blocked.shieldProofDigest.length).toBe(64);
    expect(blocked.zeroPiiAuditSummary).not.toContain("spammer@mailinator.example");
  });

  it("supports full authenticated CRUD lifecycle with idempotency, GET list, and optimistic locking", async () => {
    const { handlers } = createBookingShieldHarness();
    const auth = bearerHeader("tenant_sec_a");

    const created = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/spam-fake-email-bot-booking-shield", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f63-shield-001",
        },
        body: JSON.stringify({
          bookingAttemptId: "att_live_001",
          inviteeEmail: "bot@throwaway.example",
          clientIpHash: "sha256ip_11223344",
          disposableDomainDetected: true,
          mxRecordValid: false,
          turnstileScore: 0.15,
          velocityPerMinute: 12,
          honeypotTriggered: false,
        }),
      })
    );
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const createdBody = (await created.json()) as { data: { id: string; payloadJson: string } };
    expect(createdBody.data.payloadJson).not.toContain("bot@throwaway.example");

    const payload = JSON.parse(createdBody.data.payloadJson) as {
      contractVersion: string;
      verdict: string;
      riskScore: number;
      emailDomainHash: string;
      shieldProofDigest: string;
      zeroPiiAuditSummary: string;
    };
    expect(payload.contractVersion).toBe(BOOKING_SHIELD_CONTRACT_VERSION);
    expect(payload.verdict).toBe("BLOCK");
    expect(payload.riskScore).toBe(100);
    expect(payload.emailDomainHash.length).toBe(64);
    expect(payload.shieldProofDigest.length).toBe(64);
    expect(payload.zeroPiiAuditSummary).toContain("verdict=BLOCK");

    const dedup = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/spam-fake-email-bot-booking-shield", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f63-shield-001",
        },
        body: JSON.stringify({
          bookingAttemptId: "att_live_001",
          inviteeEmail: "bot@throwaway.example",
          clientIpHash: "sha256ip_11223344",
          disposableDomainDetected: true,
          mxRecordValid: false,
          turnstileScore: 0.15,
          velocityPerMinute: 12,
          honeypotTriggered: false,
        }),
      })
    );
    expect(dedup.status).toBe(200);

    const listed = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/spam-fake-email-bot-booking-shield", {
        headers: { authorization: auth },
      })
    );
    expect(listed.status).toBe(200);
    const listedBody = (await listed.json()) as { data: Array<{ id: string }> };
    expect(listedBody.data.length).toBe(1);
    expect(listedBody.data[0].id).toBe(createdBody.data.id);

    const conflict = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/spam-fake-email-bot-booking-shield", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({ id: createdBody.data.id, expectedVersion: 4, status: "BLOCKED" }),
      })
    );
    expect(conflict.status).toBe(409);

    const patched = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/spam-fake-email-bot-booking-shield", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({
          id: createdBody.data.id,
          expectedVersion: 1,
          status: "BLOCKED",
          turnstileScore: 0.1,
        }),
      })
    );
    expect(patched.status).toBe(200);

    const deleted = await handlers.DELETE(
      new Request(
        `https://alcalen.test/api/v2/alcalen/spam-fake-email-bot-booking-shield?id=${createdBody.data.id}`,
        {
          method: "DELETE",
          headers: { authorization: auth },
        }
      )
    );
    expect(deleted.status).toBe(200);
  });

  it("enforces 401 unauth, 403 cross-tenant IDOR protection, and 400 DAG cycle rejection", async () => {
    const { handlers } = createBookingShieldHarness();

    const unauth = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/spam-fake-email-bot-booking-shield")
    );
    expect(unauth.status).toBe(401);

    const crossTenant = await handlers.GET(
      new Request(
        "https://alcalen.test/api/v2/alcalen/spam-fake-email-bot-booking-shield?tenantId=tenant_other",
        {
          headers: { authorization: bearerHeader("tenant_sec_a") },
        }
      )
    );
    expect(crossTenant.status).toBe(403);

    const cycle = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/spam-fake-email-bot-booking-shield", {
        method: "POST",
        headers: {
          authorization: bearerHeader("tenant_sec_a"),
          "content-type": "application/json",
          "idempotency-key": "f63-cycle-001",
        },
        body: JSON.stringify({
          bookingAttemptId: "att_cycle_01",
          inviteeEmail: "probe@acme.example",
          clientIpHash: "sha256ip_cycle001",
          shieldNodes: ["mx_check", "turnstile"],
          shieldEdges: [
            { from: "mx_check", to: "turnstile" },
            { from: "turnstile", to: "mx_check" },
          ],
        }),
      })
    );
    expect(cycle.status).toBe(400);
  });
});
