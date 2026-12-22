import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createResourceRoomBookingPrismaRouteHandlers,
  type ResourceRoomBookingPrismaDeps,
  solveOptimalResourceIntersection,
} from "./resource_room_booking_prisma_repository";

const SECRET = "alcalen-f47-resource-room-booking-secret-2026-prod";

function createResourceBookingHarness() {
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
    alcalenResourceBookingGraphF47: delegate,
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
  const deps: ResourceRoomBookingPrismaDeps = { prisma, resolveAuth, signingSecret: SECRET };
  return { handlers: createResourceRoomBookingPrismaRouteHandlers(deps), rows, ledger };
}

function bearerHeader(tenantId: string, role: "admin" | "operator" = "admin"): string {
  return `Bearer ${issueAlcalenBearerToken({ sub: "usr_f47", tenantId, roles: [role] }, SECRET)}`;
}

describe("R18-F47 Resource, Room & Equipment Booking", () => {
  it("computes R38 optimal smallest-fit room intersection with 100% conflict-free precomputed slots", () => {
    const solved = solveOptimalResourceIntersection({
      attendeeCount: 4,
      requiredEquipment: ["ultrasound", "sink"],
      staffAvailableSlotIds: ["slot_0900", "slot_1000", "slot_1100"],
      useR38OptimalRoomFit: true,
      rooms: [
        {
          roomId: "suite_large_12",
          capacity: 12,
          equipmentTags: ["ultrasound", "sink", "xray"],
          availableSlotIds: ["slot_0900", "slot_1000"],
        },
        {
          roomId: "exam_room_05",
          capacity: 5,
          equipmentTags: ["ultrasound", "sink"],
          availableSlotIds: ["slot_1000", "slot_1100"],
        },
      ],
    });
    expect(solved.selectedRoomId).toBe("exam_room_05");
    expect(solved.selectedSlotId).toBe("slot_1000");
    expect(solved.conflictFree100Pct).toBe(true);
    expect(solved.conflictCount).toBe(0);
    expect(solved.roomFitWasteSeats).toBe(1);
    expect(solved.precomputedConflictFreeSlots).toEqual(["slot_1000", "slot_1100"]);
  });

  it("supports full authenticated CRUD lifecycle with location-scoped ReBAC, idempotency, and optimistic locking", async () => {
    const { handlers } = createResourceBookingHarness();
    const auth = bearerHeader("tenant_clinic_a");

    const createReq = new Request("https://alcalen.test/api/v2/alcalen/resource-booking", {
      method: "POST",
      headers: {
        authorization: auth,
        "content-type": "application/json",
        "idempotency-key": "f47-res-001",
      },
      body: JSON.stringify({
        locationId: "clinic_north_01",
        rebacLocationPolicyId: "r22_loc_north_staff",
        attendeeCount: 3,
        requiredEquipment: ["chair", "lamp"],
        staffAvailableSlotIds: ["slot_1400", "slot_1500"],
        rooms: [
          {
            roomId: "studio_b",
            capacity: 4,
            equipmentTags: ["chair", "lamp", "mirror"],
            availableSlotIds: ["slot_1500"],
          },
        ],
      }),
    });
    const created = await handlers.POST(createReq);
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const createdBody = (await created.json()) as { data: { id: string; payloadJson: string } };
    const payload = JSON.parse(createdBody.data.payloadJson) as {
      selectedRoomId: string;
      conflictFree100Pct: boolean;
      r22RebacChecked: boolean;
    };
    expect(payload.selectedRoomId).toBe("studio_b");
    expect(payload.conflictFree100Pct).toBe(true);
    expect(payload.r22RebacChecked).toBe(false);

    const dedup = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/resource-booking", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f47-res-001",
        },
        body: JSON.stringify({
          locationId: "clinic_north_01",
          rebacLocationPolicyId: "r22_loc_north_staff",
          attendeeCount: 3,
          requiredEquipment: ["chair", "lamp"],
          staffAvailableSlotIds: ["slot_1400", "slot_1500"],
          rooms: [
            {
              roomId: "studio_b",
              capacity: 4,
              equipmentTags: ["chair", "lamp", "mirror"],
              availableSlotIds: ["slot_1500"],
            },
          ],
        }),
      })
    );
    expect(dedup.status).toBe(200);

    const conflict = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/resource-booking", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({ id: createdBody.data.id, expectedVersion: 5, status: "RELEASED" }),
      })
    );
    expect(conflict.status).toBe(409);

    const patched = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/resource-booking", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({ id: createdBody.data.id, expectedVersion: 1, status: "RELEASED" }),
      })
    );
    expect(patched.status).toBe(200);

    const deleted = await handlers.DELETE(
      new Request(`https://alcalen.test/api/v2/alcalen/resource-booking?id=${createdBody.data.id}`, {
        method: "DELETE",
        headers: { authorization: auth },
      })
    );
    expect(deleted.status).toBe(200);
  });

  it("enforces 401 unauth, 403 cross-tenant isolation, and 400 Kahn DAG cycle guard", async () => {
    const { handlers } = createResourceBookingHarness();
    const unauth = await handlers.GET(new Request("https://alcalen.test/api/v2/alcalen/resource-booking"));
    expect(unauth.status).toBe(401);

    const crossTenant = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/resource-booking?tenantId=tenant_other", {
        headers: { authorization: bearerHeader("tenant_clinic_a") },
      })
    );
    expect(crossTenant.status).toBe(403);

    const cycle = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/resource-booking", {
        method: "POST",
        headers: {
          authorization: bearerHeader("tenant_clinic_a"),
          "content-type": "application/json",
          "idempotency-key": "f47-cycle-001",
        },
        body: JSON.stringify({
          locationId: "clinic_north_01",
          rebacLocationPolicyId: "r22_loc_north_staff",
          attendeeCount: 2,
          requiredEquipment: [],
          staffAvailableSlotIds: ["slot_0900"],
          rooms: [{ roomId: "rm_1", capacity: 2, equipmentTags: [], availableSlotIds: ["slot_0900"] }],
          resourceNodes: ["room_a", "equip_b"],
          resourceEdges: [
            { from: "room_a", to: "equip_b" },
            { from: "equip_b", to: "room_a" },
          ],
        }),
      })
    );
    expect(cycle.status).toBe(400);
  });
});
