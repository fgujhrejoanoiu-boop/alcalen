import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createPreBookingNdaGatePrismaRouteHandlers,
  evaluatePreBookingNdaGate,
  type PreBookingNdaGatePrismaDeps,
} from "./pre_booking_nda_gate_prisma_repository";

const SECRET = "alcalen-f56-pre-booking-nda-gate-secret-2026-prod";

function createNdaGateHarness() {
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
    alcalenPreBookingNdaGateF56: delegate,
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
  const deps: PreBookingNdaGatePrismaDeps = { prisma, resolveAuth, signingSecret: SECRET };
  return { handlers: createPreBookingNdaGatePrismaRouteHandlers(deps), rows, ledger };
}

function bearerHeader(tenantId: string, role: "admin" | "operator" = "admin"): string {
  return `Bearer ${issueAlcalenBearerToken({ sub: "usr_f56", tenantId, roles: [role] }, SECRET)}`;
}

beforeEach(() => {
  vi.stubEnv(
    "ALCALEN_R33_APPROVALS",
    JSON.stringify([
      {
        tenantId: "tenant_legal_a",
        bookingId: "bk_signet_01",
        email: "counsel@client.example",
        envelope: "env_r33_7788",
        thumbprint: "cert_thumbprint_abc12345",
        expiresAt: new Date(Date.now() + 600000).toISOString(),
      },
    ])
  );
});
afterEach(() => vi.unstubAllEnvs());
describe("R18-F56 R33 Pre-Booking NDA & Consent Gate", () => {
  it("blocks unsigned bookings with mobile reflow recovery and checks trusted approval evidence", () => {
    const blocked = evaluatePreBookingNdaGate({
      tenantId: "tenant_legal_a",
      bookingId: "bk_nda_01",
      r33EnvelopeId: "env_r33_1001",
      signedBeforeConfirm: false,
      dropOffDetected: true,
    });
    expect(blocked.bookingConfirmationAllowed).toBe(false);
    expect(blocked.bookingConfirmationBlocked).toBe(true);
    expect(blocked.mobileReflowSignActive).toBe(true);
    expect(blocked.padesProofDigest).toBeNull();

    const signed = evaluatePreBookingNdaGate({
      tenantId: "tenant_legal_a",
      verified: true,
      bookingId: "bk_nda_02",
      r33EnvelopeId: "env_r33_1002",
      signedBeforeConfirm: true,
      padesSignerCertificateThumbprint: "sha256:9f86d081884c7d659a2feaa0c55ad015",
      dropOffDetected: false,
    });
    expect(signed.bookingConfirmationAllowed).toBe(true);
    expect(signed.signedIntake100Pct).toBe(true);
    expect(signed.padesProofDigest?.length).toBe(64);
  });

  it("supports full authenticated CRUD lifecycle with idempotency and optimistic locking", async () => {
    const { handlers } = createNdaGateHarness();
    const auth = bearerHeader("tenant_legal_a");

    const created = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/pre-booking-nda-gate", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f56-nda-001",
        },
        body: JSON.stringify({
          bookingId: "bk_signet_01",
          inviteeEmail: "counsel@client.example",
          r33EnvelopeId: "env_r33_7788",
          signedBeforeConfirm: true,
          padesSignerCertificateThumbprint: "cert_thumbprint_abc12345",
        }),
      })
    );
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const createdBody = (await created.json()) as { data: { id: string; payloadJson: string } };
    const payload = JSON.parse(createdBody.data.payloadJson) as {
      bookingConfirmationAllowed: boolean;
      signedIntake100Pct: boolean;
      consentAttestation: string;
    };
    expect(payload.bookingConfirmationAllowed).toBe(true);
    expect(payload.signedIntake100Pct).toBe(true);
    expect(payload.consentAttestation.length).toBe(64);

    const dedup = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/pre-booking-nda-gate", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f56-nda-001",
        },
        body: JSON.stringify({
          bookingId: "bk_signet_01",
          inviteeEmail: "counsel@client.example",
          r33EnvelopeId: "env_r33_7788",
          signedBeforeConfirm: true,
          padesSignerCertificateThumbprint: "cert_thumbprint_abc12345",
        }),
      })
    );
    expect(dedup.status).toBe(200);

    const conflict = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/pre-booking-nda-gate", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({ id: createdBody.data.id, expectedVersion: 4, status: "ACTIVE" }),
      })
    );
    expect(conflict.status).toBe(409);

    const patched = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/pre-booking-nda-gate", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({ id: createdBody.data.id, expectedVersion: 1, status: "ACTIVE" }),
      })
    );
    expect(patched.status).toBe(200);

    const deleted = await handlers.DELETE(
      new Request(`https://alcalen.test/api/v2/alcalen/pre-booking-nda-gate?id=${createdBody.data.id}`, {
        method: "DELETE",
        headers: { authorization: auth },
      })
    );
    expect(deleted.status).toBe(200);
  });

  it("enforces 401 unauth, 403 cross-tenant isolation, and 400 Kahn DAG cycle guard", async () => {
    const { handlers } = createNdaGateHarness();
    const unauth = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/pre-booking-nda-gate")
    );
    expect(unauth.status).toBe(401);

    const crossTenant = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/pre-booking-nda-gate?tenantId=tenant_other", {
        headers: { authorization: bearerHeader("tenant_legal_a") },
      })
    );
    expect(crossTenant.status).toBe(403);

    const cycle = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/pre-booking-nda-gate", {
        method: "POST",
        headers: {
          authorization: bearerHeader("tenant_legal_a"),
          "content-type": "application/json",
          "idempotency-key": "f56-cycle-001",
        },
        body: JSON.stringify({
          bookingId: "bk_cycle",
          inviteeEmail: "c@acme.example",
          r33EnvelopeId: "env_cycle",
          signedBeforeConfirm: false,
          gateNodes: ["nda", "confirm"],
          gateEdges: [
            { from: "nda", to: "confirm" },
            { from: "confirm", to: "nda" },
          ],
        }),
      })
    );
    expect(cycle.status).toBe(400);
  });
});
