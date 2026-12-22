import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createFocusTimeClusteringPrismaRouteHandlers,
  type FocusTimeClusteringPrismaDeps,
  scoreClusteredSlots,
} from "./focus_time_clustering_prisma_repository";

const SECRET = "alcalen-f58-focus-time-clustering-secret-2026-prod";

function createFocusClusteringHarness() {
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
        const nextDeletedAt = update.deletedAt !== undefined ? update.deletedAt : cur.deletedAt;
        rows[idx] = {
          ...cur,
          status: update.status ?? cur.status,
          version: update.version ?? cur.version,
          payloadJson: update.payloadJson ?? cur.payloadJson,
          auditChecksum: update.auditChecksum ?? cur.auditChecksum,
          deletedAt: nextDeletedAt,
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
          const nextDeletedAt = data.deletedAt !== undefined ? data.deletedAt : r.deletedAt;
          rows[i] = {
            ...r,
            status: data.status ?? r.status,
            version: data.version ?? r.version,
            payloadJson: data.payloadJson ?? r.payloadJson,
            auditChecksum: data.auditChecksum ?? r.auditChecksum,
            deletedAt: nextDeletedAt,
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
    alcalenFocusTimeClusteringF58: delegate,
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
  const deps: FocusTimeClusteringPrismaDeps = { prisma, resolveAuth, signingSecret: SECRET };
  return { handlers: createFocusTimeClusteringPrismaRouteHandlers(deps), rows, ledger };
}

function bearerHeader(tenantId: string, role: "admin" | "operator" = "admin"): string {
  return `Bearer ${issueAlcalenBearerToken({ sub: "usr_f58", tenantId, roles: [role] }, SECRET)}`;
}

describe("R18-F58 Focus-Time Defense & Meeting Clustering", () => {
  it("clusters adjacent meetings >= 75% KPI and estimates weekly focus hours saved >= 4", () => {
    const result = scoreClusteredSlots({
      protectedFocusBlocks: [
        { dayOfWeek: 1, startHour: 9, endHour: 12 },
        { dayOfWeek: 2, startHour: 9, endHour: 12 },
        { dayOfWeek: 3, startHour: 13, endHour: 16 },
      ],
      candidateSlots: [
        { slotId: "slot_mon_14", adjacentToExistingMeeting: true, overlapsFocusBlock: false },
        { slotId: "slot_tue_14", adjacentToExistingMeeting: true, overlapsFocusBlock: false },
        { slotId: "slot_wed_10", adjacentToExistingMeeting: true, overlapsFocusBlock: false },
        { slotId: "slot_thu_15", adjacentToExistingMeeting: false, overlapsFocusBlock: false },
        { slotId: "slot_mon_10", adjacentToExistingMeeting: false, overlapsFocusBlock: true },
      ],
      strictMode: true,
    });

    expect(result.softPreferModeActive).toBe(false);
    expect(result.availableSlotCount).toBe(4);
    expect(result.clusteredSlotCount).toBe(3);
    expect(result.clusteredSlotRatioPct).toBe(75);
    expect(result.meetsClusterRatioKpi).toBe(true);
    expect(result.weeklyFocusHoursSaved).toBeGreaterThanOrEqual(4);
    expect(result.meetsWeeklyFocusHoursKpi).toBe(true);
    expect(result.scoredSlots[0]?.recommendation).toBe("CLUSTER_PREFERRED");
  });

  it("falls back to softPreferModeActive when strictMode yields 0 available slots", () => {
    const result = scoreClusteredSlots({
      protectedFocusBlocks: [{ dayOfWeek: 1, startHour: 9, endHour: 17 }],
      candidateSlots: [
        { slotId: "slot_a", adjacentToExistingMeeting: true, overlapsFocusBlock: true },
        { slotId: "slot_b", adjacentToExistingMeeting: false, overlapsFocusBlock: true },
      ],
      strictMode: true,
    });

    expect(result.softPreferModeActive).toBe(true);
    expect(result.availableSlotCount).toBe(2);
    expect(result.scoredSlots[0]?.slotId).toBe("slot_a");
    expect(result.scoredSlots[0]?.recommendation).toBe("SOFT_PREFER_FALLBACK");
    expect(result.weeklyFocusHoursSaved).toBeGreaterThanOrEqual(4);
  });

  it("supports full authenticated CRUD lifecycle with idempotency, SHA-256 digest, and optimistic locking", async () => {
    const { handlers } = createFocusClusteringHarness();
    const auth = bearerHeader("tenant_focus_a");

    const created = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/focus-time-clustering", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f58-rule-001",
        },
        body: JSON.stringify({
          ownerUserId: "usr_deep_work_01",
          protectedFocusBlocks: [
            { dayOfWeek: 1, startHour: 9, endHour: 12 },
            { dayOfWeek: 3, startHour: 9, endHour: 12 },
            { dayOfWeek: 5, startHour: 9, endHour: 12 },
          ],
          candidateSlots: [
            { slotId: "s1", adjacentToExistingMeeting: true, overlapsFocusBlock: false },
            { slotId: "s2", adjacentToExistingMeeting: true, overlapsFocusBlock: false },
            { slotId: "s3", adjacentToExistingMeeting: true, overlapsFocusBlock: false },
            { slotId: "s4", adjacentToExistingMeeting: false, overlapsFocusBlock: false },
          ],
          strictMode: true,
          r38ProtectorEnabled: true,
          r07FocusMetricKey: "r07_focus_defense_weekly_hours",
        }),
      })
    );
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const createdBody = (await created.json()) as {
      data: { id: string; payloadJson: string };
      event: { type: string };
    };
    expect(createdBody.event.type).toBe("com.meridian.r18.focus_time_defense_meeting_clustering.v1");

    const payload = JSON.parse(createdBody.data.payloadJson) as {
      clusteredSlotRatioPct: number;
      meetsClusterRatioKpi: boolean;
      softPreferModeActive: boolean;
      weeklyFocusHoursSaved: number;
      ruleDigest: string;
      policyAttestation: string;
    };
    expect(payload.clusteredSlotRatioPct).toBe(75);
    expect(payload.meetsClusterRatioKpi).toBe(true);
    expect(payload.softPreferModeActive).toBe(false);
    expect(payload.weeklyFocusHoursSaved).toBeGreaterThanOrEqual(4);
    expect(payload.ruleDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(payload.policyAttestation).toMatch(/^[a-f0-9]{64}$/);

    const dedup = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/focus-time-clustering", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f58-rule-001",
        },
        body: JSON.stringify({
          ownerUserId: "usr_deep_work_01",
          protectedFocusBlocks: [{ dayOfWeek: 1, startHour: 9, endHour: 12 }],
          candidateSlots: [{ slotId: "s1", adjacentToExistingMeeting: true, overlapsFocusBlock: false }],
          strictMode: true,
        }),
      })
    );
    expect(dedup.status).toBe(200);
    expect(dedup.headers.get("cache-control")).toBe("no-store");

    const conflict = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/focus-time-clustering", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({ id: createdBody.data.id, expectedVersion: 9, status: "PAUSED" }),
      })
    );
    expect(conflict.status).toBe(409);

    const patched = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/focus-time-clustering", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({
          id: createdBody.data.id,
          expectedVersion: 1,
          status: "SOFT_PREFER",
          strictMode: false,
        }),
      })
    );
    expect(patched.status).toBe(200);
    expect(patched.headers.get("cache-control")).toBe("no-store");

    const deleted = await handlers.DELETE(
      new Request(`https://alcalen.test/api/v2/alcalen/focus-time-clustering?id=${createdBody.data.id}`, {
        method: "DELETE",
        headers: { authorization: auth },
      })
    );
    expect(deleted.status).toBe(200);
    expect(deleted.headers.get("cache-control")).toBe("no-store");
  });

  it("enforces 401 unauth, 403 cross-tenant isolation, and 400 Kahn DAG cycle guard", async () => {
    const { handlers } = createFocusClusteringHarness();
    const unauth = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/focus-time-clustering")
    );
    expect(unauth.status).toBe(401);

    const crossTenant = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/focus-time-clustering?tenantId=tenant_other", {
        headers: { authorization: bearerHeader("tenant_focus_a") },
      })
    );
    expect(crossTenant.status).toBe(403);

    const cycle = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/focus-time-clustering", {
        method: "POST",
        headers: {
          authorization: bearerHeader("tenant_focus_a"),
          "content-type": "application/json",
          "idempotency-key": "f58-cycle-001",
        },
        body: JSON.stringify({
          ownerUserId: "usr_cycle_01",
          protectedFocusBlocks: [{ dayOfWeek: 1, startHour: 9, endHour: 12 }],
          candidateSlots: [{ slotId: "s_cycle", adjacentToExistingMeeting: true, overlapsFocusBlock: false }],
          focusNodes: ["protect", "cluster"],
          focusEdges: [
            { from: "protect", to: "cluster" },
            { from: "cluster", to: "protect" },
          ],
        }),
      })
    );
    expect(cycle.status).toBe(400);
  });
});
