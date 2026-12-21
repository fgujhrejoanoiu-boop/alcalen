import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  type AttributionEvaluationResult,
  type AttributionUtmCapturePrismaDeps,
  createAttributionUtmCapturePrismaRouteHandlers,
  evaluateAttributionUtmCapture,
} from "./attribution_utm_capture_prisma_repository";

const SECRET = "alcalen-f52-r29-attribution-utm-capture-secret-2026";

function createAttributionHarness() {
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
    alcalenAttributionUtmCaptureF52: delegate,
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
  const deps: AttributionUtmCapturePrismaDeps = { prisma, resolveAuth, signingSecret: SECRET };
  return { handlers: createAttributionUtmCapturePrismaRouteHandlers(deps), rows, ledger };
}

function bearerHeader(tenantId: string, role: "admin" | "operator" = "admin"): string {
  return `Bearer ${issueAlcalenBearerToken({ sub: "usr_f52", tenantId, roles: [role] }, SECRET)}`;
}

describe("R18-F52 R29 Attribution & Hidden UTM Capture", () => {
  it("evaluates R29 click-ID capture, ITP first-party query pass, and GDPR consent stripping", () => {
    const standard = evaluateAttributionUtmCapture(
      {
        bookingUrl:
          "https://book.alcalen.example/demo?r29_click_id=r29_clk_100&utm_source=google&utm_medium=cpc&utm_campaign=q4_ent",
        r29ClickId: "r29_clk_100",
        utmSource: "google",
        utmMedium: "cpc",
        utmCampaign: "q4_ent",
        utmTerm: "enterprise scheduler",
        utmContent: "hero_cta",
        gdprConsentGranted: true,
        itpCookieStripped: false,
        r26DealId: "deal_r26_901",
        r07RoasMetricKey: "r07.roas.q4_ent",
      },
      SECRET
    );
    expect(standard.capturedClickId).toBe("r29_clk_100");
    expect(standard.piiStripped).toBe(false);
    expect(standard.firstPartyQueryPassActive).toBe(false);
    expect(standard.utmRetentionPct).toBe(100);
    expect(standard.aggregateCampaignChannel).toBe("google/cpc");
    expect(standard.recommendedState).toBe("ACTIVE");
    expect(standard.attributionDigest.length).toBe(64);
    expect(standard.roasAttestationHmac.length).toBe(64);

    const itpBypass = evaluateAttributionUtmCapture(
      {
        bookingUrl: "https://book.alcalen.example/demo?r29_click_id=r29_clk_200&utm_source=linkedin",
        r29ClickId: "r29_clk_200",
        utmSource: "linkedin",
        utmMedium: "paid_social",
        utmCampaign: "abm_exec",
        gdprConsentGranted: true,
        itpCookieStripped: true,
        r26DealId: "deal_r26_902",
        r07RoasMetricKey: "r07.roas.abm",
      },
      SECRET
    );
    expect(itpBypass.firstPartyQueryPassActive).toBe(true);
    expect(itpBypass.utmRetentionPct).toBe(100);
    expect(itpBypass.recommendedState).toBe("FIRST_PARTY_QUERY_PASS");

    const gdprDenied = evaluateAttributionUtmCapture(
      {
        bookingUrl:
          "https://book.alcalen.example/demo?r29_click_id=r29_secret_pii_300&email=lead@acme.example&utm_source=meta&utm_medium=paid",
        r29ClickId: "r29_secret_pii_300",
        utmSource: "meta",
        utmMedium: "paid",
        utmCampaign: "emea_launch",
        utmTerm: "private_term",
        utmContent: "variant_b",
        gdprConsentGranted: false,
        itpCookieStripped: true,
        r26DealId: "deal_r26_903",
        r07RoasMetricKey: "r07.roas.emea",
      },
      SECRET
    );
    expect(gdprDenied.capturedClickId).toBeNull();
    expect(gdprDenied.piiStripped).toBe(true);
    expect(gdprDenied.utmTerm).toBeNull();
    expect(gdprDenied.utmContent).toBeNull();
    expect(gdprDenied.aggregateCampaignChannel).toBe("meta/paid");
    expect(gdprDenied.bookingUrl).not.toContain("r29_secret_pii_300");
    expect(gdprDenied.bookingUrl).not.toContain("lead@acme.example");
    expect(gdprDenied.recommendedState).toBe("GDPR_REDACTED");
  });

  it("supports authenticated CRUD lifecycle with idempotency, Cache-Control, and optimistic locking", async () => {
    const { handlers } = createAttributionHarness();
    const auth = bearerHeader("tenant_attr_a");

    const createReq = new Request("https://alcalen.test/api/v2/alcalen/r29-attribution-hidden-utm-capture", {
      method: "POST",
      headers: {
        authorization: auth,
        "content-type": "application/json",
        "idempotency-key": "f52-attr-001",
      },
      body: JSON.stringify({
        bookingUrl: "https://book.alcalen.example/exec?r29_click_id=r29_clk_live_1",
        r29ClickId: "r29_clk_live_1",
        utmSource: "google",
        utmMedium: "cpc",
        utmCampaign: "annual_upgrade",
        utmTerm: "calendar automation",
        utmContent: "search_ad_1",
        gdprConsentGranted: true,
        itpCookieStripped: true,
        r26DealId: "deal_r26_live_1",
        r07RoasMetricKey: "r07.roas.annual",
      }),
    });
    const created = await handlers.POST(createReq);
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const createdBody = (await created.json()) as {
      data: { id: string; version: number; payloadJson: string };
    };
    const parsed = JSON.parse(createdBody.data.payloadJson) as AttributionEvaluationResult;
    expect(parsed.capturedClickId).toBe("r29_clk_live_1");
    expect(parsed.firstPartyQueryPassActive).toBe(true);
    expect(parsed.utmRetentionPct).toBe(100);
    expect(parsed.closedLoopRoasReady).toBe(true);

    const dedup = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/r29-attribution-hidden-utm-capture", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f52-attr-001",
        },
        body: JSON.stringify({
          bookingUrl: "https://book.alcalen.example/exec?r29_click_id=r29_clk_live_1",
          r29ClickId: "r29_clk_live_1",
          utmSource: "google",
          utmMedium: "cpc",
          utmCampaign: "annual_upgrade",
        }),
      })
    );
    expect(dedup.status).toBe(200);
    expect(dedup.headers.get("cache-control")).toBe("no-store");

    const conflict = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/r29-attribution-hidden-utm-capture", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({ id: createdBody.data.id, expectedVersion: 99, status: "GDPR_REDACTED" }),
      })
    );
    expect(conflict.status).toBe(409);

    const patched = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/r29-attribution-hidden-utm-capture", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({
          id: createdBody.data.id,
          expectedVersion: 1,
          status: "GDPR_REDACTED",
          gdprConsentGranted: false,
        }),
      })
    );
    expect(patched.status).toBe(200);
    const redacted = JSON.parse((await patched.clone().json()).data.payloadJson);
    expect(redacted).toMatchObject({
      capturedClickId: null,
      r26DealId: null,
      gdprConsentGranted: false,
      utmTerm: null,
      closedLoopRoasReady: false,
    });
    expect(redacted.bookingUrl).toBe("https://book.alcalen.example");
    expect(patched.headers.get("cache-control")).toBe("no-store");

    const listed = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/r29-attribution-hidden-utm-capture", {
        method: "GET",
        headers: { authorization: auth },
      })
    );
    expect(listed.status).toBe(200);
    expect(listed.headers.get("cache-control")).toBe("no-store");

    const deleted = await handlers.DELETE(
      new Request(
        `https://alcalen.test/api/v2/alcalen/r29-attribution-hidden-utm-capture?id=${createdBody.data.id}`,
        {
          method: "DELETE",
          headers: { authorization: auth },
        }
      )
    );
    expect(deleted.status).toBe(200);
  });

  it("enforces 401 unauth, 403 cross-tenant isolation, GDPR redaction on POST, and 400 Kahn DAG cycle guard", async () => {
    const { handlers } = createAttributionHarness();
    const unauth = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/r29-attribution-hidden-utm-capture")
    );
    expect(unauth.status).toBe(401);

    const crossTenant = await handlers.GET(
      new Request(
        "https://alcalen.test/api/v2/alcalen/r29-attribution-hidden-utm-capture?tenantId=tenant_other",
        {
          headers: { authorization: bearerHeader("tenant_attr_a") },
        }
      )
    );
    expect(crossTenant.status).toBe(403);

    const gdprPost = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/r29-attribution-hidden-utm-capture", {
        method: "POST",
        headers: {
          authorization: bearerHeader("tenant_attr_a"),
          "content-type": "application/json",
          "idempotency-key": "f52-gdpr-001",
        },
        body: JSON.stringify({
          bookingUrl: "https://book.alcalen.example/eu?r29_click_id=r29_eu_pii_999&utm_source=bing",
          r29ClickId: "r29_eu_pii_999",
          utmSource: "bing",
          utmMedium: "cpc",
          utmCampaign: "eu_privacy",
          gdprConsentGranted: false,
        }),
      })
    );
    expect(gdprPost.status).toBe(201);
    const gdprBody = (await gdprPost.json()) as { data: { payloadJson: string } };
    expect(gdprBody.data.payloadJson).not.toContain("r29_eu_pii_999");

    const cycle = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/r29-attribution-hidden-utm-capture", {
        method: "POST",
        headers: {
          authorization: bearerHeader("tenant_attr_a"),
          "content-type": "application/json",
          "idempotency-key": "f52-cycle-001",
        },
        body: JSON.stringify({
          bookingUrl: "https://book.alcalen.example/cycle?r29_click_id=r29_cycle_1",
          r29ClickId: "r29_cycle_1",
          utmSource: "newsletter",
          utmMedium: "email",
          utmCampaign: "dag_test",
          attributionNodes: ["r29_click", "r26_deal"],
          attributionEdges: [
            { from: "r29_click", to: "r26_deal" },
            { from: "r26_deal", to: "r29_click" },
          ],
        }),
      })
    );
    expect(cycle.status).toBe(400);
  });
});
