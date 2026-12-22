import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  computeDynamicOverlaySlots,
  createDynamicCalendarOverlayPrismaRouteHandlers,
  type DynamicCalendarOverlayPrismaDeps,
} from "./dynamic_calendar_overlay_prisma_repository";

const SECRET = "alcalen-f53-dynamic-calendar-overlay-secret-2026-prod";

function createOverlayHarness() {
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
    alcalenDynamicCalendarOverlayF53: delegate,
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
  const deps: DynamicCalendarOverlayPrismaDeps = { prisma, resolveAuth, signingSecret: SECRET };
  return { handlers: createDynamicCalendarOverlayPrismaRouteHandlers(deps), rows, ledger };
}

function bearerHeader(tenantId: string, role: "admin" | "operator" = "admin"): string {
  return `Bearer ${issueAlcalenBearerToken({ sub: "usr_f53", tenantId, roles: [role] }, SECRET)}`;
}

describe("R18-F53 Dynamic Calendar Overlay (SavvyCal UX)", () => {
  it("intersects host slots minus transient invitee busy windows under 300ms SLA and triggers anon ICS fallback", () => {
    const hostSlots = [
      { startIso: "2026-12-20T09:00:00Z", endIso: "2026-12-20T09:30:00Z", rank: 2 },
      { startIso: "2026-12-20T10:00:00Z", endIso: "2026-12-20T10:30:00Z", rank: 1 },
      { startIso: "2026-12-20T11:00:00Z", endIso: "2026-12-20T11:30:00Z", rank: 3 },
    ];
    const busySlots = [{ startIso: "2026-12-20T09:15:00Z", endIso: "2026-12-20T09:45:00Z" }];

    const fastResult = computeDynamicOverlaySlots(hostSlots, busySlots, {
      provider: "google",
      overlayLoadLatencyMs: 120,
      oauthFrictionDetected: false,
    });
    expect(fastResult.slaWithin300msOverlay).toBe(true);
    expect(fastResult.zeroStorageReadOnly).toBe(true);
    expect(fastResult.conflictCount).toBe(1);
    expect(fastResult.rankedCandidateSlots).toEqual([
      { startIso: "2026-12-20T10:00:00Z", endIso: "2026-12-20T10:30:00Z", rank: 1 },
      { startIso: "2026-12-20T11:00:00Z", endIso: "2026-12-20T11:30:00Z", rank: 3 },
    ]);
    expect(fastResult.anonIcsFallbackActive).toBe(false);
    expect(fastResult.effectiveProvider).toBe("google");
    expect(fastResult.recommendedState).toBe("ACTIVE");

    const frictionResult = computeDynamicOverlaySlots(hostSlots, busySlots, {
      provider: "microsoft",
      overlayLoadLatencyMs: 420,
      oauthFrictionDetected: true,
    });
    expect(frictionResult.slaWithin300msOverlay).toBe(false);
    expect(frictionResult.anonIcsFallbackActive).toBe(true);
    expect(frictionResult.effectiveProvider).toBe("anon_ics");
    expect(frictionResult.recommendedState).toBe("ANON_ICS_FALLBACK");
  });

  it("supports full authenticated CRUD lifecycle with zero-storage read-only guarantee, SHA-256 digest, idempotency, and optimistic locking", async () => {
    const { handlers } = createOverlayHarness();
    const auth = bearerHeader("tenant_overlay_a");

    const createReq = new Request(
      "https://alcalen.test/api/v2/alcalen/dynamic-calendar-overlay-savvycal-ux",
      {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f53-overlay-001",
        },
        body: JSON.stringify({
          provider: "google",
          hostCalendarId: "cal_host_primary",
          zeroStorageReadOnly: true,
          overlayLoadLatencyMs: 185,
          oauthFrictionDetected: true,
          hostCandidateSlots: [
            { startIso: "2026-12-21T14:00:00Z", endIso: "2026-12-21T14:30:00Z", rank: 1 },
            { startIso: "2026-12-21T15:00:00Z", endIso: "2026-12-21T15:30:00Z", rank: 2 },
          ],
          transientInviteeBusySlots: [
            {
              startIso: "2026-12-21T14:00:00Z",
              endIso: "2026-12-21T14:15:00Z",
              title: "CONFIDENTIAL_INVITEE_BOARD_SYNC",
            },
          ],
        }),
      }
    );
    const created = await handlers.POST(createReq);
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const createdBody = (await created.json()) as {
      data: { id: string; version: number; payloadJson: string };
    };
    expect(createdBody.data.payloadJson).not.toContain("CONFIDENTIAL_INVITEE_BOARD_SYNC");

    const parsedPayload = JSON.parse(createdBody.data.payloadJson) as {
      zeroStorageReadOnly: boolean;
      rawInviteeTitlesStored: number;
      slaWithin300msOverlay: boolean;
      anonIcsFallbackActive: boolean;
      effectiveProvider: string;
      conflictCount: number;
      rankedCandidateSlots: Array<{ startIso: string; endIso: string; rank: number }>;
      overlaySessionDigest: string;
    };
    expect(parsedPayload.zeroStorageReadOnly).toBe(true);
    expect(parsedPayload.rawInviteeTitlesStored).toBe(0);
    expect(parsedPayload.slaWithin300msOverlay).toBe(true);
    expect(parsedPayload.anonIcsFallbackActive).toBe(true);
    expect(parsedPayload.effectiveProvider).toBe("anon_ics");
    expect(parsedPayload.conflictCount).toBe(1);
    expect(parsedPayload.rankedCandidateSlots).toHaveLength(1);
    expect(parsedPayload.overlaySessionDigest).toMatch(/^[0-9a-f]{64}$/);

    const dedup = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/dynamic-calendar-overlay-savvycal-ux", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f53-overlay-001",
        },
        body: JSON.stringify({
          provider: "google",
          hostCalendarId: "cal_host_primary",
        }),
      })
    );
    expect(dedup.status).toBe(200);

    const conflict = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/dynamic-calendar-overlay-savvycal-ux", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({ id: createdBody.data.id, expectedVersion: 99, status: "PAUSED" }),
      })
    );
    expect(conflict.status).toBe(409);

    const patched = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/dynamic-calendar-overlay-savvycal-ux", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({
          id: createdBody.data.id,
          expectedVersion: 1,
          status: "ANON_ICS_FALLBACK",
          overlayLoadLatencyMs: 210,
        }),
      })
    );
    expect(patched.status).toBe(200);

    const listed = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/dynamic-calendar-overlay-savvycal-ux", {
        method: "GET",
        headers: { authorization: auth },
      })
    );
    expect(listed.status).toBe(200);

    const deleted = await handlers.DELETE(
      new Request(
        `https://alcalen.test/api/v2/alcalen/dynamic-calendar-overlay-savvycal-ux?id=${createdBody.data.id}`,
        {
          method: "DELETE",
          headers: { authorization: auth },
        }
      )
    );
    expect(deleted.status).toBe(200);
  });

  it("enforces 401 unauth, 403 cross-tenant isolation, 400 zero-storage check, and 400 Kahn DAG cycle guard", async () => {
    const { handlers } = createOverlayHarness();
    const unauth = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/dynamic-calendar-overlay")
    );
    expect(unauth.status).toBe(401);

    const crossTenant = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/dynamic-calendar-overlay?tenantId=tenant_other", {
        headers: { authorization: bearerHeader("tenant_overlay_a") },
      })
    );
    expect(crossTenant.status).toBe(403);

    const invalidZeroStorage = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/dynamic-calendar-overlay", {
        method: "POST",
        headers: {
          authorization: bearerHeader("tenant_overlay_a"),
          "content-type": "application/json",
          "idempotency-key": "f53-zero-storage-001",
        },
        body: JSON.stringify({
          provider: "google",
          hostCalendarId: "cal_host_primary",
          zeroStorageReadOnly: false,
        }),
      })
    );
    expect(invalidZeroStorage.status).toBe(400);

    const cycle = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/dynamic-calendar-overlay", {
        method: "POST",
        headers: {
          authorization: bearerHeader("tenant_overlay_a"),
          "content-type": "application/json",
          "idempotency-key": "f53-cycle-001",
        },
        body: JSON.stringify({
          provider: "microsoft",
          hostCalendarId: "cal_host_cycle",
          overlayNodes: ["google", "anon_ics"],
          overlayEdges: [
            { from: "google", to: "anon_ics" },
            { from: "anon_ics", to: "google" },
          ],
        }),
      })
    );
    expect(cycle.status).toBe(400);
  });
});
