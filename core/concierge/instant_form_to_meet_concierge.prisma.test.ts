import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import {
  createDbAlcalenAuthResolver,
  type PrismaApiKeyRecord,
  sha256Hex,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createInstantFormConciergePrismaRouteHandlers,
  evaluateLeadConciergeRoute,
  type InstantFormConciergePrismaDeps,
} from "./instant_form_concierge_prisma_repository";

const SECRET = "alcalen-f41-instant-concierge-signing-secret-2026-prod";
const BASE_URL = "https://app.alcalen.test/api/v2/alcalen/instant-form-to-meet-concierge";
const RAW_API_KEY = "alc_live_f41_operator_key_2026";

function createConciergeHarness() {
  const rows: AlcalenStateRow[] = [];
  const ledger: AlcalenUsageLedgerRow[] = [];
  const apiKeys: PrismaApiKeyRecord[] = [
    {
      id: "key-f41-team-42",
      userId: 42,
      teamId: 42,
      hashedKey: sha256Hex(RAW_API_KEY),
      expiresAt: new Date(Date.now() + 3_600_000),
      user: {
        id: 42,
        teams: [{ teamId: 42, userId: 42, accepted: true, role: "ADMIN" }],
      },
    },
  ];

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
    alcalenInstantFormConciergeF41: delegate,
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
      async findUnique({ where }: { where: { hashedKey: string } }) {
        return apiKeys.find((k) => k.hashedKey === where.hashedKey) ?? null;
      },
      async update() {
        return {};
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

  const deps: InstantFormConciergePrismaDeps = {
    prisma,
    resolveAuth: createDbAlcalenAuthResolver({ prisma, signingSecret: SECRET }),
    signingSecret: SECRET,
  };
  return { handlers: createInstantFormConciergePrismaRouteHandlers(deps), ledger };
}

function bearer(tenantId: string, roles: ("admin" | "operator" | "auditor")[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  const token = issueAlcalenBearerToken(
    { sub: `usr-f41-${tenantId}`, tenantId, roles, iat: nowSec, exp: nowSec + 3600 },
    SECRET
  );
  return { authorization: `Bearer ${token}` };
}

describe("R18-F41 Instant Form-to-Meet Concierge Prisma Route Suite", () => {
  it("runs POST/idempotency/GET/PATCH/DELETE lifecycle with GDPR/spam gate, <250ms SLA, and 409 lock", async () => {
    const { handlers, ledger } = createConciergeHarness();

    const createRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-f41-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f41-idem-sla-pass-1",
        },
        body: JSON.stringify({
          leadEmailDomain: "AcmeCorp.IO",
          formId: "demo-request-v2",
          gdprConsentGranted: true,
          spamScore: 12,
          crmLookupSource: "r26_live",
          assignedOwnerId: "rep-na-007",
          routeToSlotMs: 138,
          ruleNodes: ["form-submit", "gdpr-check", "crm-lookup", "slot-render"],
          ruleEdges: [
            { from: "form-submit", to: "gdpr-check" },
            { from: "gdpr-check", to: "crm-lookup" },
            { from: "crm-lookup", to: "slot-render" },
          ],
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      data: { id: string; version: number; payloadJson: string };
      deduplicated: boolean;
    };
    expect(created.deduplicated).toBe(false);

    const payload = JSON.parse(created.data.payloadJson) as {
      featureId: string;
      contractVersion: string;
      leadEmailDomain: string;
      formId: string;
      gdprConsentGranted: boolean;
      spamScore: number;
      crmLookupSource: string;
      assignedOwnerId: string;
      routeToSlotMs: number;
      conciergeRoutingDigest: string;
      routingOutcome: string;
      slaTargetMs: number;
      slaCompliant: boolean;
    };
    const expected = evaluateLeadConciergeRoute({
      tenantId: "tenant-f41-1",
      leadEmailDomain: "AcmeCorp.IO",
      formId: "demo-request-v2",
      gdprConsentGranted: true,
      spamScore: 12,
      crmLookupSource: "r26_live",
      assignedOwnerId: "rep-na-007",
      routeToSlotMs: 138,
    });

    expect(payload.featureId).toBe("R18-F41");
    expect(payload.contractVersion).toBe("internal.core.v1");
    expect(payload.leadEmailDomain).toBe("acmecorp.io");
    expect(payload.formId).toBe("demo-request-v2");
    expect(payload.gdprConsentGranted).toBe(true);
    expect(payload.spamScore).toBe(12);
    expect(payload.crmLookupSource).toBe("r26_live");
    expect(payload.assignedOwnerId).toBe("rep-na-007");
    expect(payload.routeToSlotMs).toBe(138);
    expect(payload.conciergeRoutingDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(payload.conciergeRoutingDigest).toBe(expected.conciergeRoutingDigest);
    expect(payload.routingOutcome).toBe("BOOKABLE");
    expect(payload.slaTargetMs).toBe(250);
    expect(payload.slaCompliant).toBe(true);

    const replayRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-f41-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f41-idem-sla-pass-1",
        },
        body: JSON.stringify({
          leadEmailDomain: "AcmeCorp.IO",
          formId: "demo-request-v2",
          gdprConsentGranted: true,
          spamScore: 12,
          crmLookupSource: "r26_live",
          assignedOwnerId: "rep-na-007",
          routeToSlotMs: 138,
        }),
      })
    );
    expect(replayRes.status).toBe(200);
    const replayed = (await replayRes.json()) as { data: { id: string }; deduplicated: boolean };
    expect(replayed.deduplicated).toBe(true);
    expect(replayed.data.id).toBe(created.data.id);

    const listRes = await handlers.GET(
      new Request(BASE_URL, { headers: bearer("tenant-f41-1", ["auditor"]) })
    );
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { data: { id: string }[] };
    expect(listed.data.length).toBe(1);

    const conflictRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-f41-1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 99, status: "SPAM_BLOCKED" }),
      })
    );
    expect(conflictRes.status).toBe(409);

    const patchRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-f41-1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: created.data.version,
          status: "ACTIVE",
          routeToSlotMs: 162,
        }),
      })
    );
    expect(patchRes.status).toBe(200);

    const delRes = await handlers.DELETE(
      new Request(`${BASE_URL}?id=${created.data.id}`, {
        method: "DELETE",
        headers: bearer("tenant-f41-1", ["admin"]),
      })
    );
    expect(delRes.status).toBe(200);
    expect(ledger.length).toBeGreaterThanOrEqual(1);
  });

  it("enforces GDPR consent gate, spam score threshold, and <250ms route-to-slot SLA", async () => {
    const { handlers } = createConciergeHarness();

    const noGdprRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-f41-gate", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f41-no-gdpr-1",
        },
        body: JSON.stringify({
          leadEmailDomain: "eu-lead.de",
          formId: "webinar-form",
          gdprConsentGranted: false,
          crmLookupSource: "cached_owner_map",
          assignedOwnerId: "rep-eu-002",
        }),
      })
    );
    expect(noGdprRes.status).toBe(201);
    const noGdprPayload = JSON.parse(
      ((await noGdprRes.json()) as { data: { payloadJson: string } }).data.payloadJson
    ) as { routingOutcome: string; slaCompliant: boolean; spamScore: number; routeToSlotMs: number };
    expect(noGdprPayload.spamScore).toBe(5);
    expect(noGdprPayload.routeToSlotMs).toBe(145);
    expect(noGdprPayload.routingOutcome).toBe("GDPR_BLOCKED");
    expect(noGdprPayload).toMatchObject({
      leadEmailDomain: null,
      assignedOwnerId: null,
      conciergeRoutingDigest: null,
    });
    expect(noGdprPayload.slaCompliant).toBe(false);

    const spamRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-f41-gate", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f41-spam-1",
        },
        body: JSON.stringify({
          leadEmailDomain: "disposable.test",
          formId: "pricing-form",
          gdprConsentGranted: true,
          spamScore: 50,
          crmLookupSource: "cached_owner_map",
          assignedOwnerId: "rep-na-009",
          routeToSlotMs: 120,
        }),
      })
    );
    expect(spamRes.status).toBe(201);
    const spamPayload = JSON.parse(
      ((await spamRes.json()) as { data: { payloadJson: string } }).data.payloadJson
    ) as { routingOutcome: string; slaCompliant: boolean };
    expect(spamPayload.routingOutcome).toBe("SPAM_BLOCKED");
    expect(spamPayload.slaCompliant).toBe(false);

    const slowRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-f41-gate", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f41-slow-1",
        },
        body: JSON.stringify({
          leadEmailDomain: "enterprise.example",
          formId: "contact-sales",
          gdprConsentGranted: true,
          spamScore: 10,
          crmLookupSource: "r26_live",
          assignedOwnerId: "rep-ent-001",
          routeToSlotMs: 250,
        }),
      })
    );
    expect(slowRes.status).toBe(201);
    const slowPayload = JSON.parse(
      ((await slowRes.json()) as { data: { payloadJson: string } }).data.payloadJson
    ) as { routingOutcome: string; slaCompliant: boolean };
    expect(slowPayload.routingOutcome).toBe("SLA_BREACHED");
    expect(slowPayload.slaCompliant).toBe(false);
  });

  it("enforces DB API key auth, 401 without credentials, 403 cross-tenant IDOR, and 400 DAG cycle rejection", async () => {
    const { handlers } = createConciergeHarness();

    const unauth = await handlers.GET(new Request(BASE_URL));
    expect(unauth.status).toBe(401);

    const apiKeyCreate = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "x-api-key": RAW_API_KEY,
          "content-type": "application/json",
          "idempotency-key": "f41-apikey-create-1",
        },
        body: JSON.stringify({
          leadEmailDomain: "partner.io",
          formId: "partner-intake",
          gdprConsentGranted: true,
          crmLookupSource: "r26_live",
          assignedOwnerId: "rep-partner-1",
        }),
      })
    );
    expect(apiKeyCreate.status).toBe(201);

    const crossTenantIdorGet = await handlers.GET(
      new Request(`${BASE_URL}?tenantId=team-99`, {
        headers: { "x-api-key": RAW_API_KEY },
      })
    );
    expect(crossTenantIdorGet.status).toBe(403);

    const crossTenantIdorHeader = await handlers.GET(
      new Request(BASE_URL, {
        headers: {
          "x-api-key": RAW_API_KEY,
          "x-tenant-id": "team-99",
        },
      })
    );
    expect(crossTenantIdorHeader.status).toBe(403);

    const cyclicDag = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...bearer("team-42", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          leadEmailDomain: "cycle.test",
          formId: "cycle-form",
          gdprConsentGranted: true,
          crmLookupSource: "cached_owner_map",
          assignedOwnerId: "rep-cycle-1",
          ruleNodes: ["rule-a", "rule-b"],
          ruleEdges: [
            { from: "rule-a", to: "rule-b" },
            { from: "rule-b", to: "rule-a" },
          ],
        }),
      })
    );
    expect(cyclicDag.status).toBe(400);
  });
});
