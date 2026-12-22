import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createEmailEdgeNegotiatorPrismaRouteHandlers,
  type EmailEdgeNegotiatorPrismaDeps,
  evaluateEmailEdgeNegotiation,
} from "./email_edge_negotiator_prisma_repository";

const SECRET = "alcalen-f51-email-edge-negotiator-secret-2026-prod";

function createEmailNegotiatorHarness() {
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
    alcalenEmailEdgeNegotiatorF51: delegate,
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
  const deps: EmailEdgeNegotiatorPrismaDeps = { prisma, resolveAuth, signingSecret: SECRET };
  return { handlers: createEmailEdgeNegotiatorPrismaRouteHandlers(deps), rows, ledger };
}

function bearerHeader(tenantId: string, role: "admin" | "operator" = "admin"): string {
  return `Bearer ${issueAlcalenBearerToken({ sub: "usr_f51", tenantId, roles: [role] }, SECRET)}`;
}

describe("R18-F51 R25 Email Edge Negotiator (AI Concierge)", () => {
  it("enforces DKIM/SPF quarantine, ambiguous-TZ clarify link, and <15s email response SLA", () => {
    const quarantined = evaluateEmailEdgeNegotiation({
      threadId: "thr_01",
      dkimVerified: false,
      spfVerified: true,
      detectedTimezone: "America/New_York",
      timezoneAmbiguous: false,
      proposedSlots: ["2026-12-20T15:00:00Z"],
      responseLatencyMs: 3200,
    });
    expect(quarantined.replyAction).toBe("QUARANTINE_UNVERIFIED_SENDER");
    expect(quarantined.senderAuthenticated).toBe(false);

    const clarify = evaluateEmailEdgeNegotiation({
      threadId: "thr_02",
      dkimVerified: true,
      spfVerified: true,
      timezoneAmbiguous: true,
      proposedSlots: ["2026-12-20T15:00:00Z"],
      responseLatencyMs: 4100,
    });
    expect(clarify.replyAction).toBe("SEND_TZ_CLARIFY_LINK");
    expect(clarify.clarifyLinkRequired).toBe(true);
    expect(clarify.clarifyUrl).toContain("thr_02");
    expect(clarify.slaWithin15sEmail).toBe(true);

    const reply = evaluateEmailEdgeNegotiation({
      threadId: "thr_03",
      dkimVerified: true,
      spfVerified: true,
      detectedTimezone: "Europe/Berlin",
      timezoneAmbiguous: false,
      proposedSlots: ["2026-12-20T16:00:00Z"],
      responseLatencyMs: 2800,
    });
    expect(reply.replyAction).toBe("SEND_AI_REPLY");
    expect(reply.selectedSlot).toBe("2026-12-20T16:00:00Z");
  });

  it("supports full authenticated CRUD lifecycle with idempotency and optimistic locking", async () => {
    const { handlers } = createEmailNegotiatorHarness();
    const auth = bearerHeader("tenant_email_a");

    const created = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/email-edge-negotiator", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f51-thr-001",
        },
        body: JSON.stringify({
          threadId: "thr_acme_101",
          senderEmail: "prospect@acme.example",
          locale: "de-DE",
          dkimVerified: true,
          spfVerified: true,
          detectedTimezone: "Europe/Berlin",
          proposedSlots: ["2026-12-21T10:00:00Z", "2026-12-21T14:00:00Z"],
          responseLatencyMs: 3900,
        }),
      })
    );
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const createdBody = (await created.json()) as { data: { id: string; payloadJson: string } };
    const payload = JSON.parse(createdBody.data.payloadJson) as {
      replyAction: string;
      slaWithin15sEmail: boolean;
      replyAttestation: string | null;
    };
    expect(payload.replyAction).toBe("QUARANTINE_UNVERIFIED_SENDER");
    expect(payload.slaWithin15sEmail).toBe(true);
    expect(payload.replyAttestation).toBeNull();

    const dedup = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/email-edge-negotiator", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f51-thr-001",
        },
        body: JSON.stringify({
          threadId: "thr_acme_101",
          senderEmail: "prospect@acme.example",
          dkimVerified: true,
          spfVerified: true,
          detectedTimezone: "Europe/Berlin",
          proposedSlots: ["2026-12-21T10:00:00Z"],
        }),
      })
    );
    expect(dedup.status).toBe(200);

    const conflict = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/email-edge-negotiator", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({ id: createdBody.data.id, expectedVersion: 9, status: "QUARANTINED" }),
      })
    );
    expect(conflict.status).toBe(409);

    const patched = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/email-edge-negotiator", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({ id: createdBody.data.id, expectedVersion: 1, status: "QUARANTINED" }),
      })
    );
    expect(patched.status).toBe(200);

    const deleted = await handlers.DELETE(
      new Request(`https://alcalen.test/api/v2/alcalen/email-edge-negotiator?id=${createdBody.data.id}`, {
        method: "DELETE",
        headers: { authorization: auth },
      })
    );
    expect(deleted.status).toBe(200);
  });

  it("enforces 401 unauth, 403 cross-tenant isolation, and 400 Kahn DAG cycle guard", async () => {
    const { handlers } = createEmailNegotiatorHarness();
    const unauth = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/email-edge-negotiator")
    );
    expect(unauth.status).toBe(401);

    const crossTenant = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/email-edge-negotiator?tenantId=tenant_other", {
        headers: { authorization: bearerHeader("tenant_email_a") },
      })
    );
    expect(crossTenant.status).toBe(403);

    const cycle = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/email-edge-negotiator", {
        method: "POST",
        headers: {
          authorization: bearerHeader("tenant_email_a"),
          "content-type": "application/json",
          "idempotency-key": "f51-cycle-001",
        },
        body: JSON.stringify({
          threadId: "thr_cycle",
          senderEmail: "c@acme.example",
          dkimVerified: true,
          spfVerified: true,
          proposedSlots: ["2026-12-22T10:00:00Z"],
          negotiationNodes: ["parse", "propose"],
          negotiationEdges: [
            { from: "parse", to: "propose" },
            { from: "propose", to: "parse" },
          ],
        }),
      })
    );
    expect(cycle.status).toBe(400);
  });
});
