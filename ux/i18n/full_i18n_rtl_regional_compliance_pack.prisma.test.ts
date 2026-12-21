import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createI18nCompliancePrismaRouteHandlers,
  type I18nCompliancePrismaDeps,
  resolveTextDirection,
} from "./i18n_compliance_prisma_repository";

const SECRET = "alcalen-f33-i18n-compliance-signing-secret-2026-prod";
const BASE_URL = "https://app.alcalen.test/api/v2/alcalen/full-i18n-rtl-regional-compliance-pack";

function createI18nComplianceHarness() {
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
    alcalenI18nOverrideBundleF33: delegate,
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

  const deps: I18nCompliancePrismaDeps = {
    prisma,
    resolveAuth: createDbAlcalenAuthResolver({ prisma, signingSecret: SECRET }),
    signingSecret: SECRET,
  };
  return { handlers: createI18nCompliancePrismaRouteHandlers(deps), ledger };
}

function bearer(tenantId: string, roles: ("admin" | "operator" | "auditor")[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  const token = issueAlcalenBearerToken(
    { sub: `usr-f33-${tenantId}`, tenantId, roles, iat: nowSec, exp: nowSec + 3600 },
    SECRET
  );
  return { authorization: `Bearer ${token}` };
}

describe("R18-F33 Full i18n, RTL & Regional Compliance Pack Prisma Route Suite", () => {
  it("resolves RTL and LTR text directions accurately across BCP-47 locales", () => {
    expect(resolveTextDirection("ar-SA")).toBe("rtl");
    expect(resolveTextDirection("he-IL")).toBe("rtl");
    expect(resolveTextDirection("fa-IR")).toBe("rtl");
    expect(resolveTextDirection("ur-PK")).toBe("rtl");
    expect(resolveTextDirection("en-US")).toBe("ltr");
    expect(resolveTextDirection("de-DE")).toBe("ltr");
    expect(resolveTextDirection("hi-IN")).toBe("ltr");
  });

  it("runs POST/idempotency/GET/PATCH/DELETE lifecycle with RTL detection, <15KB SLA, and 409 lock", async () => {
    const { handlers, ledger } = createI18nComplianceHarness();

    const rtlBody = {
      bundleId: "bundle-ar-sa-v1",
      locale: "ar-SA",
      complianceRegime: "DPDP",
      icuMessages: {
        "calendar.title": "جدول المواعيد",
        "consent.banner": "نحترم خصوصيتك",
      },
      gzippedBundleKb: 11.4,
      i18nNodes: ["base", "regional", "rtl-override"],
      i18nEdges: [
        { from: "base", to: "regional" },
        { from: "regional", to: "rtl-override" },
      ],
    };

    const createRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-i18n-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f33-idem-ar-sa-1",
        },
        body: JSON.stringify(rtlBody),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      data: { id: string; version: number; payloadJson: string };
    };
    const payload = JSON.parse(created.data.payloadJson) as {
      contractVersion: string;
      locale: string;
      textDirection: string;
      complianceRegime: string;
      messageCount: number;
      bundleChecksum: string;
      slaTargetBundleKb: number;
      slaCompliant: boolean;
    };
    expect(payload.contractVersion).toBe("internal.core.v1");
    expect(payload.locale).toBe("ar-SA");
    expect(payload.textDirection).toBe("rtl");
    expect(payload.complianceRegime).toBe("DPDP");
    expect(payload.messageCount).toBe(2);
    expect(payload.bundleChecksum).toMatch(/^[a-f0-9]{64}$/);
    expect(payload.slaTargetBundleKb).toBe(15);
    expect(payload.slaCompliant).toBe(true);

    const replayRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-i18n-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f33-idem-ar-sa-1",
        },
        body: JSON.stringify(rtlBody),
      })
    );
    expect(replayRes.status).toBe(200);
    const replayed = (await replayRes.json()) as { data: { id: string } };
    expect(replayed.data.id).toBe(created.data.id);

    const oversizedLtrRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-i18n-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f33-idem-en-us-large",
        },
        body: JSON.stringify({
          bundleId: "bundle-en-us-large",
          locale: "en-US",
          complianceRegime: "GDPR",
          icuMessages: { "calendar.title": "Schedule" },
          gzippedBundleKb: 16.2,
        }),
      })
    );
    expect(oversizedLtrRes.status).toBe(201);
    const oversizedJson = (await oversizedLtrRes.json()) as { data: { payloadJson: string } };
    const oversizedPayload = JSON.parse(oversizedJson.data.payloadJson) as {
      textDirection: string;
      slaTargetBundleKb: number;
      slaCompliant: boolean;
    };
    expect(oversizedPayload.textDirection).toBe("ltr");
    expect(oversizedPayload.slaTargetBundleKb).toBe(15);
    expect(oversizedPayload.slaCompliant).toBe(false);

    const listRes = await handlers.GET(
      new Request(BASE_URL, { headers: bearer("tenant-i18n-1", ["auditor"]) })
    );
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { data: { id: string }[] };
    expect(listed.data.length).toBe(2);

    const conflictRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-i18n-1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 99, status: "PUBLISHED" }),
      })
    );
    expect(conflictRes.status).toBe(409);

    const patchRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-i18n-1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: created.data.version,
          status: "PUBLISHED",
          gzippedBundleKb: 10.8,
        }),
      })
    );
    expect(patchRes.status).toBe(200);

    const delRes = await handlers.DELETE(
      new Request(`${BASE_URL}?id=${created.data.id}`, {
        method: "DELETE",
        headers: bearer("tenant-i18n-1", ["admin"]),
      })
    );
    expect(delRes.status).toBe(200);
    expect(ledger.length).toBeGreaterThanOrEqual(1);
  });

  it("enforces fail-closed 401/403, cross-tenant IDOR isolation, and 400 DAG cycle rejection", async () => {
    const { handlers } = createI18nComplianceHarness();

    const unauth = await handlers.GET(new Request(BASE_URL));
    expect(unauth.status).toBe(401);

    const forbiddenPost = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...bearer("tenant-a", ["auditor"]), "content-type": "application/json" },
        body: JSON.stringify({
          bundleId: "bundle-a",
          locale: "de-DE",
          complianceRegime: "GDPR",
          gzippedBundleKb: 9.5,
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
          "idempotency-key": "f33-tenant-a-bundle",
        },
        body: JSON.stringify({
          bundleId: "bundle-tenant-a",
          locale: "hi-IN",
          complianceRegime: "DPDP",
          icuMessages: { "app.greeting": "नमस्ते" },
          gzippedBundleKb: 12.0,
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
          status: "ARCHIVED",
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
          bundleId: "bundle-cycle",
          locale: "en-US",
          complianceRegime: "CCPA",
          gzippedBundleKb: 8.2,
          i18nNodes: ["base", "override"],
          i18nEdges: [
            { from: "base", to: "override" },
            { from: "override", to: "base" },
          ],
        }),
      })
    );
    expect(cyclicDag.status).toBe(400);
  });
});
