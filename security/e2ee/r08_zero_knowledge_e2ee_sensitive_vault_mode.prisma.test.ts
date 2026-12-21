import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  type AesGcmEnvelope,
  createR08E2eeVaultPrismaRouteHandlers,
  decryptVaultEnvelope,
  type R08E2eeVaultPrismaDeps,
} from "./r08_e2ee_vault_prisma_repository";

const SECRET = "alcalen-f18-zero-knowledge-e2ee-vault-secret-2026-prod";

function createVaultHarness() {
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
      for (const r of rows) {
        if (
          r.id === where.id &&
          r.tenantId === where.tenantId &&
          (where.version === undefined || r.version === where.version) &&
          (where.deletedAt !== null || r.deletedAt === null)
        ) {
          Object.assign(r, data, { updatedAt: new Date() });
          count += 1;
        }
      }
      return { count };
    },
    async deleteMany({ where }: { where: { id?: string; tenantId: string } }) {
      const before = rows.length;
      const keep = rows.filter(
        (r) => !(r.tenantId === where.tenantId && (where.id === undefined || r.id === where.id))
      );
      rows.length = 0;
      rows.push(...keep);
      return { count: before - keep.length };
    },
  };

  const prisma = {
    alcalenSecurityAuditLedgerF18: delegate,
    alcalenUsageLedger: {
      async create({ data }: { data: Omit<AlcalenUsageLedgerRow, "createdAt"> }) {
        const entry: AlcalenUsageLedgerRow = { ...data, createdAt: new Date() };
        ledger.push(entry);
        return entry;
      },
      async findMany({ where }: { where: { tenantId: string } }) {
        return ledger.filter((e) => e.tenantId === where.tenantId);
      },
    },
    apiKey: {
      async findUnique() {
        return null;
      },
    },
    session: {
      async findUnique() {
        return null;
      },
    },
    membership: {
      async findFirst() {
        return null;
      },
    },
  };

  const deps: R08E2eeVaultPrismaDeps = {
    prisma,
    resolveAuth: createDbAlcalenAuthResolver({ prisma, signingSecret: SECRET }),
    signingSecret: SECRET,
  };
  return { handlers: createR08E2eeVaultPrismaRouteHandlers(deps), ledger };
}

function bearer(tenantId: string, roles: ("admin" | "operator" | "auditor")[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    authorization: `Bearer ${issueAlcalenBearerToken({ sub: "usr-f18", tenantId, roles, iat: nowSec, exp: nowSec + 3600 }, SECRET)}`,
  };
}

const vaultKey = randomBytes(32).toString("hex");
beforeEach(() => {
  vi.stubEnv("ALCALEN_VAULT_KEY", vaultKey);
});
afterEach(() => vi.unstubAllEnvs());
describe("R18-F18 R08 Zero-Knowledge AES-256-GCM E2EE Vault Prisma Route Suite", () => {
  it("encrypts sensitive payloads with AES-256-GCM (zero plaintext stored), decrypts only for owning tenant, and enforces 409 + ledger", async () => {
    const { handlers, ledger } = createVaultHarness();
    const secretNote = "Patient cardiology intake confidential token 98421";
    const res = await handlers.POST(
      new Request("https://app.alcalen.test/api/v2/alcalen/e2ee-vault", {
        method: "POST",
        headers: {
          ...bearer("tenant-e2ee", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f18-idem-1",
        },
        body: JSON.stringify({
          vaultScope: "clinical_notes",
          plaintextSecret: secretNote,
          keyVersion: 2,
          rebacRelation: "owner",
        }),
      })
    );
    expect(res.status).toBe(201);
    const created = (await res.json()) as { data: { id: string; payloadJson: string } };
    expect(created.data.payloadJson).not.toContain(secretNote);

    const payload = JSON.parse(created.data.payloadJson) as {
      envelope: AesGcmEnvelope;
      zeroKnowledgeMode: boolean;
    };
    expect(payload.zeroKnowledgeMode).toBe(false);
    expect(() => decryptVaultEnvelope(payload.envelope, SECRET, "tenant-e2ee")).toThrow();
    expect(payload.envelope.algorithm).toBe("aes-256-gcm");
    expect(decryptVaultEnvelope(payload.envelope, vaultKey, "tenant-e2ee")).toBe(secretNote);
    expect(() => decryptVaultEnvelope(payload.envelope, vaultKey, "tenant-evil")).toThrow();

    const conflict = await handlers.PATCH(
      new Request("https://app.alcalen.test/api/v2/alcalen/e2ee-vault", {
        method: "PATCH",
        headers: { ...bearer("tenant-e2ee", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 99, status: "KEY_ROTATING" }),
      })
    );
    expect(conflict.status).toBe(409);

    const del = await handlers.DELETE(
      new Request(`https://app.alcalen.test/api/v2/alcalen/e2ee-vault?id=${created.data.id}`, {
        method: "DELETE",
        headers: bearer("tenant-e2ee", ["admin"]),
      })
    );
    expect(del.status).toBe(200);
    expect(ledger.length).toBeGreaterThanOrEqual(1);
  });

  it("blocks unauthenticated callers (401) and cyclic policy DAGs (400)", async () => {
    const { handlers } = createVaultHarness();
    const unauth = await handlers.GET(new Request("https://app.alcalen.test/api/v2/alcalen/e2ee-vault"));
    expect(unauth.status).toBe(401);

    const cyc = await handlers.POST(
      new Request("https://app.alcalen.test/api/v2/alcalen/e2ee-vault", {
        method: "POST",
        headers: { ...bearer("tenant-e2ee", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          vaultScope: "legal_nda",
          plaintextSecret: "secret",
          policyNodes: ["a", "b"],
          policyEdges: [
            { from: "a", to: "b" },
            { from: "b", to: "a" },
          ],
        }),
      })
    );
    expect(cyc.status).toBe(400);
  });
});
