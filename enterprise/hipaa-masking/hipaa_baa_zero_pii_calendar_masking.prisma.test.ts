import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createHipaaZeroPiiMaskPrismaRouteHandlers,
  type HipaaZeroPiiMaskPrismaDeps,
  maskClinicalCalendarPayload,
} from "./hipaa_zero_pii_mask_prisma_repository";

const SECRET = "alcalen-f55-hipaa-zero-pii-masking-secret-2026-prod";

function createHipaaMaskHarness() {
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
    alcalenHipaaZeroPiiMaskF55: delegate,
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
  const deps: HipaaZeroPiiMaskPrismaDeps = { prisma, resolveAuth, signingSecret: SECRET };
  return { handlers: createHipaaZeroPiiMaskPrismaRouteHandlers(deps), rows, ledger };
}

function bearerHeader(tenantId: string, role: "admin" | "operator" = "admin"): string {
  return `Bearer ${issueAlcalenBearerToken({ sub: "usr_f55", tenantId, roles: [role] }, SECRET)}`;
}

beforeEach(() => {
  vi.stubEnv(
    "ALCALEN_MASKING_GRANTS",
    JSON.stringify([
      {
        tenantId: "tenant_health_a",
        actorId: "usr_f55",
        baa: "baa_2026_meridian",
        scope: "r22_clinician_ward_a",
        vault: "r08_vault_key_01",
        expiresAt: new Date(Date.now() + 600000).toISOString(),
      },
    ])
  );
});
afterEach(() => vi.unstubAllEnvs());
describe("R18-F55 HIPAA BAA & Zero-PII Calendar Masking", () => {
  it("enforces zero-PHI masking even when staff misconfigures maskingEnabled=false and encrypts PHI into R08 vault", () => {
    const masked = maskClinicalCalendarPayload(
      {
        tenantId: "tenant_health_a",
        bookingId: "bk_hipaa_99",
        r33BaaAgreementId: "baa_signed_2026_01",
        r08VaultKeyId: "r08_kms_key_health",
        rawClinicalTitle: "Jane Doe - Cardiology Follow-Up MRN-44821",
        rawClinicalNotes: "Patient reports chest tightness; review EKG results",
        staffRequestedMaskingEnabled: false,
      },
      SECRET
    );
    expect(masked.enforcedMaskOverrideApplied).toBe(true);
    expect(masked.phiLeakedCount).toBe(0);
    expect(masked.maskedExternalTitle).not.toContain("Jane Doe");
    expect(masked.maskedExternalTitle).not.toContain("Cardiology");
    expect(masked.maskedExternalDescription).not.toContain("EKG");
    expect(masked.r08VaultEnvelope.algorithm).toBe("aes-256-gcm");
    expect(masked.r08VaultEnvelope.ciphertextHex).not.toContain("Jane Doe");
    expect(masked.wormAuditDigest.length).toBe(64);
  });

  it("supports full authenticated CRUD lifecycle with zero plaintext PHI persistence, idempotency, and optimistic locking", async () => {
    const { handlers } = createHipaaMaskHarness();
    const auth = bearerHeader("tenant_health_a");

    const created = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/hipaa-zero-pii-masking", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f55-mask-001",
        },
        body: JSON.stringify({
          bookingId: "bk_clinic_42",
          calendarProvider: "google",
          r33BaaAgreementId: "baa_2026_meridian",
          r22RebacScopeId: "r22_clinician_ward_a",
          r08VaultKeyId: "r08_vault_key_01",
          rawClinicalTitle: "John Smith - Oncology Intake",
          rawClinicalNotes: "Confidential biopsy discussion SSN-000-00-0000",
          staffRequestedMaskingEnabled: false,
        }),
      })
    );
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const createdBody = (await created.json()) as { data: { id: string; payloadJson: string } };
    expect(createdBody.data.payloadJson).not.toContain("John Smith");
    expect(createdBody.data.payloadJson).not.toContain("Oncology");
    expect(createdBody.data.payloadJson).not.toContain("biopsy");
    const payload = JSON.parse(createdBody.data.payloadJson) as {
      enforcedMaskOverrideApplied: boolean;
      phiLeakedCount: number;
      hipaaBaaActive: boolean;
    };
    expect(payload.enforcedMaskOverrideApplied).toBe(true);
    expect(payload.phiLeakedCount).toBe(0);
    expect(payload.hipaaBaaActive).toBe(true);

    const dedup = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/hipaa-zero-pii-masking", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f55-mask-001",
        },
        body: JSON.stringify({
          bookingId: "bk_clinic_42",
          calendarProvider: "google",
          r33BaaAgreementId: "baa_2026_meridian",
          r22RebacScopeId: "r22_clinician_ward_a",
          r08VaultKeyId: "r08_vault_key_01",
          rawClinicalTitle: "John Smith - Oncology Intake",
          rawClinicalNotes: "Confidential biopsy discussion",
        }),
      })
    );
    expect(dedup.status).toBe(200);

    const conflict = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/hipaa-zero-pii-masking", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({ id: createdBody.data.id, expectedVersion: 7, status: "LOCKED_WORM" }),
      })
    );
    expect(conflict.status).toBe(409);

    const patched = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/hipaa-zero-pii-masking", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({ id: createdBody.data.id, expectedVersion: 1, status: "LOCKED_WORM" }),
      })
    );
    expect(patched.status).toBe(200);

    const deleted = await handlers.DELETE(
      new Request(`https://alcalen.test/api/v2/alcalen/hipaa-zero-pii-masking?id=${createdBody.data.id}`, {
        method: "DELETE",
        headers: { authorization: auth },
      })
    );
    expect(deleted.status).toBe(200);
  });

  it("enforces 401 unauth, 403 cross-tenant isolation, and 400 Kahn DAG cycle guard", async () => {
    const { handlers } = createHipaaMaskHarness();
    const unauth = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/hipaa-zero-pii-masking")
    );
    expect(unauth.status).toBe(401);

    const crossTenant = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/hipaa-zero-pii-masking?tenantId=tenant_other", {
        headers: { authorization: bearerHeader("tenant_health_a") },
      })
    );
    expect(crossTenant.status).toBe(403);

    const cycle = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/hipaa-zero-pii-masking", {
        method: "POST",
        headers: {
          authorization: bearerHeader("tenant_health_a"),
          "content-type": "application/json",
          "idempotency-key": "f55-cycle-001",
        },
        body: JSON.stringify({
          bookingId: "bk_cycle",
          calendarProvider: "microsoft_graph",
          r33BaaAgreementId: "baa_2026_meridian",
          r22RebacScopeId: "r22_scope",
          r08VaultKeyId: "r08_key",
          rawClinicalTitle: "Visit",
          rawClinicalNotes: "Notes",
          complianceNodes: ["mask", "vault"],
          complianceEdges: [
            { from: "mask", to: "vault" },
            { from: "vault", to: "mask" },
          ],
        }),
      })
    );
    expect(cycle.status).toBe(400);
  });
});
