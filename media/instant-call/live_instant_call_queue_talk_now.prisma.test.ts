import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createLiveInstantCallQueuePrismaRouteHandlers,
  dispatchInstantCallQueue,
  type LiveInstantCallQueuePrismaDeps,
} from "./live_instant_call_queue_prisma_repository";

const SECRET = "alcalen-f59-live-instant-call-queue-secret-2026-prod";

function createLiveInstantCallQueueHarness() {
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
    alcalenLiveInstantCallQueueF59: delegate,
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
  const deps: LiveInstantCallQueuePrismaDeps = { prisma, resolveAuth, signingSecret: SECRET };
  return { handlers: createLiveInstantCallQueuePrismaRouteHandlers(deps), rows, ledger };
}

function bearerHeader(tenantId: string, role: "admin" | "operator" = "admin"): string {
  return `Bearer ${issueAlcalenBearerToken({ sub: "usr_f59", tenantId, roles: [role] }, SECRET)}`;
}

describe("R18-F59 Live Instant Call Queue (Talk Now)", () => {
  it("routes qualified lead to best online rep and mints R27 instant room within <20s SLA", () => {
    const decision = dispatchInstantCallQueue({
      leadId: "lead_901",
      r38QualificationScore: 88,
      onlineReps: [
        { repId: "rep_busy", presenceState: "BUSY", activeCalls: 1 },
        { repId: "rep_offline", presenceState: "OFFLINE", activeCalls: 0 },
        { repId: "rep_load_2", presenceState: "ONLINE", activeCalls: 2 },
        { repId: "rep_load_0", presenceState: "ONLINE", activeCalls: 0 },
      ],
      callConsentBannerAccepted: true,
      connectLatencySec: 11.5,
      pickupRatePct: 72,
    });
    expect(decision.queueAction).toBe("RING_REP_AND_MINT_R27_ROOM");
    expect(decision.assignedRepId).toBe("rep_load_0");
    expect(decision.r27RoomId).toBe("r27_instant_lead_901_rep_load_0");
    expect(decision.instantSlotBookFallbackActive).toBe(false);
    expect(decision.callConsentBannerVerified).toBe(true);
    expect(decision.connectSlaMet).toBe(true);
    expect(decision.pickupKpiMet).toBe(true);
    expect(decision.fallbackSlotUrl).toBeNull();
  });

  it("activates instant slot book fallback when no rep is online", () => {
    const fallback = dispatchInstantCallQueue({
      leadId: "lead_offline_01",
      r38QualificationScore: 76,
      onlineReps: [
        { repId: "rep_a", presenceState: "BUSY", activeCalls: 2 },
        { repId: "rep_b", presenceState: "OFFLINE", activeCalls: 0 },
      ],
      callConsentBannerAccepted: true,
      connectLatencySec: 24,
      pickupRatePct: 58,
    });
    expect(fallback.queueAction).toBe("INSTANT_SLOT_BOOK_FALLBACK");
    expect(fallback.assignedRepId).toBeNull();
    expect(fallback.r27RoomId).toBeNull();
    expect(fallback.instantSlotBookFallbackActive).toBe(true);
    expect(fallback.fallbackSlotUrl).toContain("lead_offline_01");
    expect(fallback.connectSlaMet).toBe(false);
    expect(fallback.pickupKpiMet).toBe(false);
  });

  it("verifies call consent banner before minting an instant call room", () => {
    const noConsent = dispatchInstantCallQueue({
      leadId: "lead_noconsent",
      r38QualificationScore: 95,
      onlineReps: [{ repId: "rep_ready", presenceState: "ONLINE", activeCalls: 0 }],
      callConsentBannerAccepted: false,
      connectLatencySec: 6,
      pickupRatePct: 80,
    });
    expect(noConsent.queueAction).toBe("CONSENT_REQUIRED");
    expect(noConsent.callConsentBannerVerified).toBe(false);
    expect(noConsent.instantSlotBookFallbackActive).toBe(true);
    expect(noConsent.r27RoomId).toBeNull();
  });

  it("supports full authenticated CRUD lifecycle with idempotency, digests, and optimistic locking", async () => {
    const { handlers } = createLiveInstantCallQueueHarness();
    const auth = bearerHeader("tenant_call_a");

    const created = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/live-instant-call-queue-talk-now", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f59-lead-001",
        },
        body: JSON.stringify({
          leadId: "lead_acme_501",
          r38QualificationScore: 91,
          onlineReps: [
            { repId: "rep_01", presenceState: "ONLINE", activeCalls: 1 },
            { repId: "rep_02", presenceState: "ONLINE", activeCalls: 0 },
          ],
          callConsentBannerAccepted: true,
          connectLatencySec: 9.2,
          pickupRatePct: 78,
          r26LeadRef: "r26_lead_acme_501",
          r05PresenceChannel: "r05:presence:enterprise-ae",
        }),
      })
    );
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const createdBody = (await created.json()) as { data: { id: string; payloadJson: string } };
    const payload = JSON.parse(createdBody.data.payloadJson) as {
      assignedRepId: string;
      r27RoomId: string;
      queueAction: string;
      connectSlaMet: boolean;
      pickupKpiMet: boolean;
      queueDigest: string;
      r27InstantJoinAttestation: string;
    };
    expect(payload.assignedRepId).toBe("rep_02");
    expect(payload.r27RoomId).toBe("r27_instant_lead_acme_501_rep_02");
    expect(payload.queueAction).toBe("RING_REP_AND_MINT_R27_ROOM");
    expect(payload.connectSlaMet).toBe(true);
    expect(payload.pickupKpiMet).toBe(true);
    expect(payload.queueDigest.length).toBe(64);
    expect(payload.r27InstantJoinAttestation.length).toBe(64);

    const dedup = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/live-instant-call-queue-talk-now", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f59-lead-001",
        },
        body: JSON.stringify({
          leadId: "lead_acme_501",
          r38QualificationScore: 91,
          onlineReps: [{ repId: "rep_02", presenceState: "ONLINE", activeCalls: 0 }],
          callConsentBannerAccepted: true,
        }),
      })
    );
    expect(dedup.status).toBe(200);

    const conflict = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/live-instant-call-queue-talk-now", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({
          id: createdBody.data.id,
          expectedVersion: 9,
          status: "CONNECTED",
        }),
      })
    );
    expect(conflict.status).toBe(409);

    const patched = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/live-instant-call-queue-talk-now", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({
          id: createdBody.data.id,
          expectedVersion: 1,
          status: "CONNECTED",
        }),
      })
    );
    expect(patched.status).toBe(200);

    const deleted = await handlers.DELETE(
      new Request(
        `https://alcalen.test/api/v2/alcalen/live-instant-call-queue-talk-now?id=${createdBody.data.id}`,
        {
          method: "DELETE",
          headers: { authorization: auth },
        }
      )
    );
    expect(deleted.status).toBe(200);
  });

  it("enforces 401 unauth, 403 cross-tenant isolation, and 400 Kahn DAG cycle guard", async () => {
    const { handlers } = createLiveInstantCallQueueHarness();
    const unauth = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/live-instant-call-queue-talk-now")
    );
    expect(unauth.status).toBe(401);

    const crossTenant = await handlers.GET(
      new Request(
        "https://alcalen.test/api/v2/alcalen/live-instant-call-queue-talk-now?tenantId=tenant_other",
        {
          headers: { authorization: bearerHeader("tenant_call_a") },
        }
      )
    );
    expect(crossTenant.status).toBe(403);

    const cycle = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/live-instant-call-queue-talk-now", {
        method: "POST",
        headers: {
          authorization: bearerHeader("tenant_call_a"),
          "content-type": "application/json",
          "idempotency-key": "f59-cycle-001",
        },
        body: JSON.stringify({
          leadId: "lead_cycle",
          r38QualificationScore: 80,
          onlineReps: [{ repId: "rep_01", presenceState: "ONLINE", activeCalls: 0 }],
          callConsentBannerAccepted: true,
          queueNodes: ["qualify", "ring"],
          queueEdges: [
            { from: "qualify", to: "ring" },
            { from: "ring", to: "qualify" },
          ],
        }),
      })
    );
    expect(cycle.status).toBe(400);
  });
});
