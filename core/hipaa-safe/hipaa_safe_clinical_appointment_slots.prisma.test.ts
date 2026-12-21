import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateModelDelegate,
  AlcalenStateRow,
  AlcalenUsageLedgerDelegate,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import { createHipaaPrismaRouteHandlers } from "./hipaa_prisma_repository";

const SECRET = "alcalen-f05-hipaa-signing-secret-key-2026-prod";

function createHipaaPrismaHarness() {
  const rows: AlcalenStateRow[] = [];
  const ledger: AlcalenUsageLedgerRow[] = [];

  const model: AlcalenStateModelDelegate = {
    create: vi.fn(async ({ data }) => {
      const row: AlcalenStateRow = { ...data, deletedAt: null, createdAt: new Date(), updatedAt: new Date() };
      rows.push(row);
      return row;
    }),
    upsert: vi.fn(async ({ where, create, update }) => {
      const idx = rows.findIndex(
        (r) =>
          r.tenantId === where.tenantId_idempotencyKey.tenantId &&
          r.idempotencyKey === where.tenantId_idempotencyKey.idempotencyKey
      );
      if (idx >= 0) {
        const cur = rows[idx];
        const next: AlcalenStateRow = {
          ...cur,
          status: update.status ?? cur.status,
          version: update.version ?? cur.version,
          payloadJson: update.payloadJson ?? cur.payloadJson,
          auditChecksum: update.auditChecksum ?? cur.auditChecksum,
          deletedAt: update.deletedAt !== undefined ? update.deletedAt : cur.deletedAt,
          updatedAt: new Date(),
        };
        rows[idx] = next;
        return next;
      }
      const row: AlcalenStateRow = {
        ...create,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      rows.push(row);
      return row;
    }),
    findFirst: vi.fn(
      async ({ where }) =>
        rows.find(
          (r) =>
            r.tenantId === where.tenantId &&
            (where.id === undefined || r.id === where.id) &&
            (where.deletedAt === undefined || r.deletedAt === null)
        ) ?? null
    ),
    findUnique: vi.fn(async ({ where }) => {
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
    }),
    findMany: vi.fn(async ({ where }) =>
      rows.filter(
        (r) => r.tenantId === where.tenantId && (where.deletedAt === undefined || r.deletedAt === null)
      )
    ),
    updateMany: vi.fn(async ({ where, data }) => {
      let count = 0;
      for (const r of rows) {
        if (
          r.id === where.id &&
          r.tenantId === where.tenantId &&
          (where.version === undefined || r.version === where.version) &&
          (where.deletedAt === undefined || r.deletedAt === null)
        ) {
          if (data.status !== undefined) r.status = data.status;
          if (data.version !== undefined) r.version = data.version;
          if (data.payloadJson !== undefined) r.payloadJson = data.payloadJson;
          if (data.auditChecksum !== undefined) r.auditChecksum = data.auditChecksum;
          if (data.deletedAt !== undefined) r.deletedAt = data.deletedAt;
          count += 1;
        }
      }
      return { count };
    }),
    deleteMany: vi.fn(async () => ({ count: 0 })),
  };

  const usageLedger: AlcalenUsageLedgerDelegate = {
    create: vi.fn(async ({ data }) => {
      const row: AlcalenUsageLedgerRow = { ...data, createdAt: new Date() };
      ledger.push(row);
      return row;
    }),
    findMany: vi.fn(async () => ledger),
  };

  return { model, usageLedger, rows, ledger };
}

function bearerHeader(tenantId: string, roles: ("admin" | "operator" | "auditor")[]) {
  const now = Date.now();
  return {
    authorization: `Bearer ${issueAlcalenBearerToken(
      { sub: "clinician-1", tenantId, roles, iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + 300 },
      SECRET
    )}`,
  };
}

beforeEach(() => {
  vi.stubEnv(
    "ALCALEN_CLINICAL_GRANTS",
    JSON.stringify([
      {
        tenantId: "clinic-tenant-1",
        actorId: "clinician-1",
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      },
    ])
  );
});
afterEach(() => vi.unstubAllEnvs());
describe("R18-F05 HIPAA-Safe Clinical Appointment Slots — Live Prisma & Zero-PHI Suite", () => {
  it("pseudonymizes raw patientReference with SHA-256 so zero PHI is persisted in payloadJson", async () => {
    const { model, usageLedger, rows, ledger } = createHipaaPrismaHarness();
    const resolveAuth = createDbAlcalenAuthResolver({
      prisma: {
        apiKey: { findUnique: vi.fn(async () => null) },
        session: { findUnique: vi.fn(async () => null) },
        membership: { findFirst: vi.fn(async () => null) },
      },
      signingSecret: SECRET,
    });
    const breaker = new TenantCircuitBreaker();
    const handlers = createHipaaPrismaRouteHandlers({
      prisma: { alcalenCoreF05State: model, alcalenUsageLedger: usageLedger },
      resolveAuth,
      signingSecret: SECRET,
      circuitBreaker: breaker,
      rateLimiter: new TenantTokenBucketLimiter(20, 5),
    });

    const rawPatientId = "PATIENT-SSN-999-88-7777-JANE-DOE";
    const res = await handlers.POST(
      new Request("https://alcalen.local/api/v2/alcalen/hipaa-safe-clinical-appointment-slots", {
        method: "POST",
        headers: {
          ...bearerHeader("clinic-tenant-1", ["admin"]),
          "content-type": "application/json",
          "idempotency-key": "hipaa-idem-1",
        },
        body: JSON.stringify({
          clinicId: "clinic-west",
          clinicianId: "dr-patel",
          patientReference: rawPatientId,
          slotStartIso: "2027-01-15T14:00:00.000Z",
          slotEndIso: "2027-01-15T14:30:00.000Z",
          baaVerified: true,
          phiMaskingLevel: "STRICT_ZERO_PHI",
        }),
      })
    );

    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.event.type).toBe("com.meridian.r18.hipaa_safe_clinical_appointment_slots.v1");
    expect(rows[0].payloadJson).not.toContain(rawPatientId);
    expect(rows[0].payloadJson).toContain("Clinical Consultation (Reserved)");
    expect(ledger.length).toBe(1);

    // Cross-tenant GET is blocked with 403
    const crossTenant = await handlers.GET(
      new Request(`https://alcalen.local/api/v2/alcalen/hipaa-safe?tenantId=clinic-tenant-1`, {
        headers: bearerHeader("clinic-tenant-2", ["admin"]),
      })
    );
    expect(crossTenant.status).toBe(403);
  });

  it("rejects cyclic policy DAGs (400), stale versions (409), and preserves immutable ledger on DELETE", async () => {
    const { model, usageLedger, ledger } = createHipaaPrismaHarness();
    const resolveAuth = createDbAlcalenAuthResolver({
      prisma: {
        apiKey: { findUnique: vi.fn(async () => null) },
        session: { findUnique: vi.fn(async () => null) },
        membership: { findFirst: vi.fn(async () => null) },
      },
      signingSecret: SECRET,
    });
    const handlers = createHipaaPrismaRouteHandlers({
      prisma: { alcalenCoreF05State: model, alcalenUsageLedger: usageLedger },
      resolveAuth,
      signingSecret: SECRET,
    });

    const headers = bearerHeader("clinic-tenant-1", ["admin"]);
    const cyclic = await handlers.POST(
      new Request("https://alcalen.local/api/v2/alcalen/hipaa-safe", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          clinicId: "clinic-west",
          clinicianId: "dr-patel",
          patientReference: "PAT-01",
          slotStartIso: "2027-01-15T14:00:00.000Z",
          slotEndIso: "2027-01-15T14:30:00.000Z",
          baaVerified: true,
          phiMaskingLevel: "PSEUDONYMIZED",
          policyNodes: ["p1", "p2"],
          policyEdges: [
            { from: "p1", to: "p2" },
            { from: "p2", to: "p1" },
          ],
        }),
      })
    );
    expect(cyclic.status).toBe(400);

    const created = await handlers.POST(
      new Request("https://alcalen.local/api/v2/alcalen/hipaa-safe", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json", "idempotency-key": "hipaa-2" },
        body: JSON.stringify({
          clinicId: "clinic-west",
          clinicianId: "dr-patel",
          patientReference: "PAT-02",
          slotStartIso: "2027-01-15T15:00:00.000Z",
          slotEndIso: "2027-01-15T15:30:00.000Z",
          baaVerified: true,
          phiMaskingLevel: "STRICT_ZERO_PHI",
        }),
      })
    );
    expect(created.status).toBe(201);
    const createdJson = await created.json();

    const conflict = await handlers.PATCH(
      new Request("https://alcalen.local/api/v2/alcalen/hipaa-safe", {
        method: "PATCH",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ id: createdJson.data.id, expectedVersion: 5, status: "REVOKED" }),
      })
    );
    expect(conflict.status).toBe(409);

    const deleted = await handlers.DELETE(
      new Request(`https://alcalen.local/api/v2/alcalen/hipaa-safe?id=${createdJson.data.id}`, {
        method: "DELETE",
        headers,
      })
    );
    expect(deleted.status).toBe(200);
    expect(ledger.length).toBe(2);
  });
});
