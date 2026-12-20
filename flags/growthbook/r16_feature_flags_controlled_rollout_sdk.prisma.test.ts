import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  computeStickyBucket,
  createR16FeatureFlagsPrismaRouteHandlers,
  type R16FeatureFlagsPrismaDeps,
} from "./r16_feature_flags_prisma_repository";

const SECRET = "alcalen-f25-feature-flags-signing-secret-2026-prod";
const BASE_URL = "https://app.alcalen.test/api/v2/alcalen/feature-flags";

function createFeatureFlagsHarness() {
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
    alcalenExperimentAssignmentF25: delegate,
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

  const deps: R16FeatureFlagsPrismaDeps = {
    prisma,
    resolveAuth: createDbAlcalenAuthResolver({ prisma, signingSecret: SECRET }),
    signingSecret: SECRET,
  };
  return { handlers: createR16FeatureFlagsPrismaRouteHandlers(deps), ledger };
}

function bearer(tenantId: string, roles: ("admin" | "operator" | "auditor")[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  const token = issueAlcalenBearerToken(
    { sub: `usr-f25-${tenantId}`, tenantId, roles, iat: nowSec, exp: nowSec + 3600 },
    SECRET
  );
  return { authorization: `Bearer ${token}` };
}

describe("R18-F25 R16 Feature Flags & Controlled Rollout SDK Prisma Route Suite", () => {
  it("runs POST/GET/PATCH/DELETE lifecycle with deterministic sticky bucketing, kill-switch override, 409 lock, and ledger", async () => {
    const { handlers, ledger } = createFeatureFlagsHarness();
    const expectedBucket = computeStickyBucket("tenant-flags-1", "checkout-v2", "user-42");

    const createRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-flags-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f25-idem-sticky-1",
        },
        body: JSON.stringify({
          flagKey: "checkout-v2",
          subjectKey: "user-42",
          environment: "production",
          rolloutPercentage: 100,
          killSwitchEnabled: false,
          variants: [
            { key: "control", weightBps: 5000 },
            { key: "treatment", weightBps: 5000 },
          ],
          evaluationLatencyMs: 0.7,
          targetingRules: ["region:in", "plan:pro", "plan:pro"],
          prerequisiteNodes: ["auth-flag", "checkout-v2", "ui-banner"],
          prerequisiteEdges: [
            { from: "auth-flag", to: "checkout-v2" },
            { from: "checkout-v2", to: "ui-banner" },
          ],
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      data: { id: string; version: number; payloadJson: string };
    };
    const payload = JSON.parse(created.data.payloadJson) as {
      contractVersion: string;
      bucket: number;
      bucketDigest: string;
      inRollout: boolean;
      assignedVariant: string;
      killSwitchApplied: boolean;
      evaluationSlaCompliant: boolean;
      targetingRules: string[];
      evaluationManifestDigest: string;
    };
    expect(payload.contractVersion).toBe("contracts.telemetry.otel.v1");
    expect(payload.bucket).toBe(expectedBucket.bucket);
    expect(payload.bucketDigest).toBe(expectedBucket.digest);
    expect(payload.inRollout).toBe(true);
    expect(payload.killSwitchApplied).toBe(false);
    expect(["control", "treatment"]).toContain(payload.assignedVariant);
    expect(payload.evaluationSlaCompliant).toBe(true);
    expect(payload.targetingRules).toEqual(["plan:pro", "region:in"]);
    expect(payload.evaluationManifestDigest).toMatch(/^[a-f0-9]{64}$/);

    const killRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-flags-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f25-idem-kill-2",
        },
        body: JSON.stringify({
          flagKey: "checkout-v2",
          subjectKey: "user-42",
          rolloutPercentage: 100,
          killSwitchEnabled: true,
          evaluationLatencyMs: 3.1,
        }),
      })
    );
    expect(killRes.status).toBe(201);
    const killJson = (await killRes.json()) as { data: { payloadJson: string } };
    const killPayload = JSON.parse(killJson.data.payloadJson) as {
      assignedVariant: string;
      inRollout: boolean;
      killSwitchApplied: boolean;
      evaluationSlaCompliant: boolean;
    };
    expect(killPayload.assignedVariant).toBe("control");
    expect(killPayload.inRollout).toBe(false);
    expect(killPayload.killSwitchApplied).toBe(true);
    expect(killPayload.evaluationSlaCompliant).toBe(false);

    const listRes = await handlers.GET(
      new Request(BASE_URL, { headers: bearer("tenant-flags-1", ["auditor"]) })
    );
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { data: { id: string }[] };
    expect(listed.data.length).toBe(2);

    const conflictRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-flags-1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 99, status: "PAUSED" }),
      })
    );
    expect(conflictRes.status).toBe(409);

    const patchRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-flags-1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: created.data.version,
          status: "ROLLED_OUT",
        }),
      })
    );
    expect(patchRes.status).toBe(200);

    const delRes = await handlers.DELETE(
      new Request(`${BASE_URL}?id=${created.data.id}`, {
        method: "DELETE",
        headers: bearer("tenant-flags-1", ["admin"]),
      })
    );
    expect(delRes.status).toBe(200);
    expect(ledger.length).toBeGreaterThanOrEqual(1);
  });

  it("enforces fail-closed 401/403, cross-tenant IDOR isolation, and 400 DAG cycle rejection", async () => {
    const { handlers } = createFeatureFlagsHarness();

    const unauth = await handlers.GET(new Request(BASE_URL));
    expect(unauth.status).toBe(401);

    const forbiddenPost = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...bearer("tenant-a", ["auditor"]), "content-type": "application/json" },
        body: JSON.stringify({
          flagKey: "billing-v2",
          subjectKey: "user-1",
          rolloutPercentage: 25,
        }),
      })
    );
    expect(forbiddenPost.status).toBe(403);

    const createdRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-a", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f25-tenant-a-flag",
        },
        body: JSON.stringify({
          flagKey: "billing-v2",
          subjectKey: "user-1",
          rolloutPercentage: 25,
        }),
      })
    );
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as { data: { id: string; version: number } };

    const crossTenantGet = await handlers.GET(
      new Request(BASE_URL, { headers: bearer("tenant-b", ["admin"]) })
    );
    expect(crossTenantGet.status).toBe(200);
    const crossList = (await crossTenantGet.json()) as { data: { id: string }[] };
    expect(crossList.data).toHaveLength(0);

    const crossTenantPatch = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-b", ["admin"]), "content-type": "application/json" },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: created.data.version,
          status: "KILLED",
        }),
      })
    );
    expect(crossTenantPatch.status).toBe(404);

    const crossTenantDelete = await handlers.DELETE(
      new Request(`${BASE_URL}?id=${created.data.id}`, {
        method: "DELETE",
        headers: bearer("tenant-b", ["admin"]),
      })
    );
    expect(crossTenantDelete.status).toBe(404);

    const cyclicDag = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...bearer("tenant-a", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          flagKey: "billing-v2",
          subjectKey: "user-1",
          rolloutPercentage: 50,
          prerequisiteNodes: ["flag-a", "flag-b"],
          prerequisiteEdges: [
            { from: "flag-a", to: "flag-b" },
            { from: "flag-b", to: "flag-a" },
          ],
        }),
      })
    );
    expect(cyclicDag.status).toBe(400);
  });
});
