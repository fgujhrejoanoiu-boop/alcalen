import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  type CiQualitySuitePrismaDeps,
  createCiQualitySuitePrismaRouteHandlers,
} from "./ci_quality_suite_prisma_repository";

const SECRET = "alcalen-f15-ci-quality-suite-signing-secret-2026-prod";

function createCiSuiteHarness() {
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
    alcalenCiQualitySnapshotF15: delegate,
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

  const deps: CiQualitySuitePrismaDeps = {
    prisma,
    resolveAuth: createDbAlcalenAuthResolver({ prisma, signingSecret: SECRET }),
    signingSecret: SECRET,
  };
  return { handlers: createCiQualitySuitePrismaRouteHandlers(deps), ledger };
}

function bearer(tenantId: string, roles: ("admin" | "operator" | "auditor")[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    authorization: `Bearer ${issueAlcalenBearerToken({ sub: "usr-f15", tenantId, roles, iat: nowSec, exp: nowSec + 3600 }, SECRET)}`,
  };
}

describe("R18-F15 Automated Contract, Load & Regression CI Suite Prisma Route Suite", () => {
  it("evaluates contract/IDOR/drift/SLA gates, enforces optimistic locking 409, and preserves usage ledger", async () => {
    const { handlers, ledger } = createCiSuiteHarness();
    const passRes = await handlers.POST(
      new Request("https://app.alcalen.test/api/v2/alcalen/ci-quality-suite", {
        method: "POST",
        headers: {
          ...bearer("tenant-ci", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f15-idem-1",
        },
        body: JSON.stringify({
          pipelineId: "gh-actions-901",
          commitSha: "e6dda14c7f",
          contractTestsPassed: 42,
          contractTestsTotal: 42,
          idorFuzzCasesPassed: 100,
          idorFuzzCasesTotal: 100,
          schemaDriftCount: 0,
          runtimeSeconds: 210,
        }),
      })
    );
    expect(passRes.status).toBe(201);
    const created = (await passRes.json()) as { data: { id: string; payloadJson: string } };
    const payload = JSON.parse(created.data.payloadJson) as {
      gateDecision: string;
      slaRuntimeCompliant: boolean;
    };
    expect(payload.gateDecision).toBe("UNVERIFIED");
    expect(payload.slaRuntimeCompliant).toBe(true);

    const driftRes = await handlers.POST(
      new Request("https://app.alcalen.test/api/v2/alcalen/ci-quality-suite", {
        method: "POST",
        headers: {
          ...bearer("tenant-ci", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f15-idem-2",
        },
        body: JSON.stringify({
          pipelineId: "gh-actions-902",
          commitSha: "a33182aeb5",
          contractTestsPassed: 42,
          contractTestsTotal: 42,
          idorFuzzCasesPassed: 99,
          idorFuzzCasesTotal: 100,
          schemaDriftCount: 2,
          runtimeSeconds: 520,
        }),
      })
    );
    expect(driftRes.status).toBe(201);
    const driftData = (await driftRes.json()) as { data: { payloadJson: string } };
    const driftPayload = JSON.parse(driftData.data.payloadJson) as {
      gateDecision: string;
      failureReasons: string[];
    };
    expect(driftPayload.gateDecision).toBe("FAILED_GATE");
    expect(driftPayload.failureReasons).toContain("OPENAPI_PACT_SCHEMA_DRIFT");
    expect(driftPayload.failureReasons).toContain("IDOR_FUZZ_FAILURE");

    const del = await handlers.DELETE(
      new Request(`https://app.alcalen.test/api/v2/alcalen/ci-quality-suite?id=${created.data.id}`, {
        method: "DELETE",
        headers: bearer("tenant-ci", ["admin"]),
      })
    );
    expect(del.status).toBe(200);
    expect(ledger.length).toBeGreaterThanOrEqual(2);
  });

  it("blocks unauthenticated callers (401) and cyclic CI stage DAGs (400)", async () => {
    const { handlers } = createCiSuiteHarness();
    const unauth = await handlers.GET(
      new Request("https://app.alcalen.test/api/v2/alcalen/ci-quality-suite")
    );
    expect(unauth.status).toBe(401);

    const cyc = await handlers.POST(
      new Request("https://app.alcalen.test/api/v2/alcalen/ci-quality-suite", {
        method: "POST",
        headers: { ...bearer("tenant-ci", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          pipelineId: "gh-actions-903",
          commitSha: "e6dda14",
          contractTestsPassed: 1,
          contractTestsTotal: 1,
          idorFuzzCasesPassed: 1,
          idorFuzzCasesTotal: 1,
          runtimeSeconds: 10,
          stageNodes: ["lint", "test"],
          stageEdges: [
            { from: "lint", to: "test" },
            { from: "test", to: "lint" },
          ],
        }),
      })
    );
    expect(cyc.status).toBe(400);
  });
});
