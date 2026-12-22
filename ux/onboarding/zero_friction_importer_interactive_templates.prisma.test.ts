import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createOnboardingImporterPrismaRouteHandlers,
  type OnboardingImporterPrismaDeps,
} from "./onboarding_importer_prisma_repository";

const SECRET = "alcalen-f19-onboarding-importer-signing-secret-2026-prod";
const BASE_URL = "https://app.alcalen.test/api/v2/alcalen/onboarding-importer";

function createOnboardingImporterHarness() {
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
    alcalenOnboardingProgressF19: delegate,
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

  const deps: OnboardingImporterPrismaDeps = {
    prisma,
    resolveAuth: createDbAlcalenAuthResolver({ prisma, signingSecret: SECRET }),
    signingSecret: SECRET,
  };
  return { handlers: createOnboardingImporterPrismaRouteHandlers(deps), ledger };
}

function bearer(tenantId: string, roles: ("admin" | "operator" | "auditor" | "member")[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    authorization: `Bearer ${issueAlcalenBearerToken({ sub: "usr-f19", tenantId, roles, iat: nowSec, exp: nowSec + 3600 }, SECRET)}`,
  };
}

describe("R18-F19 Zero-Friction Importer & Interactive Templates Prisma Route Suite", () => {
  it("normalizes imported templates, tracks progressive disclosure stages, enforces LCP SLA + 409 + ledger", async () => {
    const { handlers, ledger } = createOnboardingImporterHarness();
    const postRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-onb-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f19-idem-1",
        },
        body: JSON.stringify({
          workspaceSlug: "acme-scheduling",
          sourceProvider: "calendly",
          stage: "IMPORT",
          completedSteps: ["connect_provider", "select_templates"],
          totalSteps: 4,
          lcpMs: 920,
          importedTemplates: [
            {
              externalId: "cal-101",
              title: "30m Discovery Call",
              durationMinutes: 30,
              category: "sales",
            },
            {
              externalId: "cal-102",
              title: "Clinical Intake Visit",
              durationMinutes: 45,
              category: "clinical",
            },
          ],
          workflowNodes: ["discover", "import", "preview", "activate"],
          workflowEdges: [
            { from: "discover", to: "import" },
            { from: "import", to: "preview" },
            { from: "preview", to: "activate" },
          ],
        }),
      })
    );
    expect(postRes.status).toBe(201);
    const created = (await postRes.json()) as {
      data: { id: string; version: number; payloadJson: string };
    };
    const payload = JSON.parse(created.data.payloadJson) as {
      contractVersion: string;
      providerProfile: { provider: string; adapterKey: string };
      stateMachine: { currentStage: string; nextStage: string; disclosurePanel: string };
      completionPercent: number;
      normalizedTemplates: { templateId: string; slug: string }[];
      lcpSlaCompliant: boolean;
    };
    expect(payload.contractVersion).toBe("internal.core.v1");
    expect(payload.providerProfile.provider).toBe("calendly");
    expect(payload.providerProfile.adapterKey).toBe("alcalen.importer.calendly.v1");
    expect(payload.stateMachine.currentStage).toBe("IMPORT");
    expect(payload.stateMachine.nextStage).toBe("TEMPLATE_PREVIEW");
    expect(payload.stateMachine.disclosurePanel).toBe("import_mapping");
    expect(payload.completionPercent).toBeGreaterThanOrEqual(25);
    expect(payload.normalizedTemplates).toHaveLength(2);
    expect(payload.normalizedTemplates[0].templateId).toBe("calendly:cal-101");
    expect(payload.normalizedTemplates[0].slug).toBe("30m-discovery-call");
    expect(payload.lcpSlaCompliant).toBe(true);

    const getRes = await handlers.GET(
      new Request(`${BASE_URL}?id=${created.data.id}`, {
        method: "GET",
        headers: bearer("tenant-onb-1", ["operator"]),
      })
    );
    expect(getRes.status).toBe(200);

    const conflictRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-onb-1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: 99,
          stage: "TEMPLATE_PREVIEW",
        }),
      })
    );
    expect(conflictRes.status).toBe(409);

    const patchRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-onb-1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: created.data.version,
          status: "COMPLETED",
          stage: "ACTIVATED",
          completedSteps: ["connect_provider", "select_templates", "preview", "activate"],
          lcpMs: 880,
        }),
      })
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { data: { version: number; status: string } };
    expect(patched.data.version).toBe(2);
    expect(patched.data.status).toBe("COMPLETED");

    const delRes = await handlers.DELETE(
      new Request(`${BASE_URL}?id=${created.data.id}`, {
        method: "DELETE",
        headers: bearer("tenant-onb-1", ["admin"]),
      })
    );
    expect(delRes.status).toBe(200);
    expect(ledger.length).toBeGreaterThanOrEqual(1);
  });

  it("enforces fail-closed 401/403, cross-tenant IDOR isolation, and 400 DAG cycle rejection", async () => {
    const { handlers } = createOnboardingImporterHarness();

    const unauth = await handlers.GET(new Request(BASE_URL));
    expect(unauth.status).toBe(401);

    const forbidden = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...bearer("tenant-onb-1", ["auditor"]), "content-type": "application/json" },
        body: JSON.stringify({
          workspaceSlug: "read-only-attempt",
          sourceProvider: "csv",
          stage: "DISCOVER",
        }),
      })
    );
    expect(forbidden.status).toBe(403);

    const createdRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...bearer("tenant-onb-a", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          workspaceSlug: "tenant-a-workspace",
          sourceProvider: "ics",
          stage: "TEMPLATE_PREVIEW",
          lcpMs: 1450,
        }),
      })
    );
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as { data: { id: string; payloadJson: string } };
    const createdPayload = JSON.parse(created.data.payloadJson) as { lcpSlaCompliant: boolean };
    expect(createdPayload.lcpSlaCompliant).toBe(false);

    const crossTenantGet = await handlers.GET(
      new Request(`${BASE_URL}?id=${created.data.id}`, {
        method: "GET",
        headers: bearer("tenant-onb-b", ["admin"]),
      })
    );
    expect(crossTenantGet.status).toBe(404);

    const crossTenantPatch = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-onb-b", ["admin"]), "content-type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 1, stage: "ACTIVATED" }),
      })
    );
    expect(crossTenantPatch.status).toBe(404);

    const crossTenantDelete = await handlers.DELETE(
      new Request(`${BASE_URL}?id=${created.data.id}`, {
        method: "DELETE",
        headers: bearer("tenant-onb-b", ["admin"]),
      })
    );
    expect(crossTenantDelete.status).toBe(404);

    const cycleRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...bearer("tenant-onb-a", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          workspaceSlug: "cyclic-onboarding",
          sourceProvider: "chilipiper",
          stage: "DISCOVER",
          workflowNodes: ["import", "preview"],
          workflowEdges: [
            { from: "import", to: "preview" },
            { from: "preview", to: "import" },
          ],
        }),
      })
    );
    expect(cycleRes.status).toBe(400);
  });
});
