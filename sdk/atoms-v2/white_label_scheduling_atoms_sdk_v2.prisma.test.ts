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
  type AtomsSdkV2PrismaDeps,
  createAtomsSdkV2PrismaRouteHandlers,
  evaluateAtomBundleBudget,
} from "./atoms_sdk_v2_prisma_repository";

const SECRET = "alcalen-f45-atoms-sdk-v2-signing-secret-2026-prod";
const BASE_URL = "https://app.alcalen.test/api/v2/alcalen/white-label-scheduling-atoms-sdk-v2";
const RAW_API_KEY = "alc_live_f45_operator_key_2026";

function createAtomsSdkV2Harness() {
  const rows: AlcalenStateRow[] = [];
  const ledger: AlcalenUsageLedgerRow[] = [];
  const apiKeys: PrismaApiKeyRecord[] = [
    {
      id: "key-f45-team-42",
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
    alcalenSchedulingAtomConfigF45: delegate,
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

  const deps: AtomsSdkV2PrismaDeps = {
    prisma,
    resolveAuth: createDbAlcalenAuthResolver({ prisma, signingSecret: SECRET }),
    signingSecret: SECRET,
  };
  return { handlers: createAtomsSdkV2PrismaRouteHandlers(deps), ledger };
}

function bearer(tenantId: string, roles: ("admin" | "operator" | "auditor")[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  const token = issueAlcalenBearerToken(
    { sub: `usr-f45-${tenantId}`, tenantId, roles, iat: nowSec, exp: nowSec + 3600 },
    SECRET
  );
  return { authorization: `Bearer ${token}` };
}

describe("R18-F45 White-Label Scheduling Atoms SDK v2 Prisma Route Suite", () => {
  it("runs POST/idempotency/GET/PATCH/DELETE lifecycle with Shadow DOM, <25KB & 0 CLS SLA, and 409 lock", async () => {
    const { handlers, ledger } = createAtomsSdkV2Harness();

    const createRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-atom-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f45-idem-sla-pass-1",
        },
        body: JSON.stringify({
          atomId: "booker-slot-picker-v2",
          renderMode: "web_component_shadow_dom",
          allowedOrigin: "https://booking.customer.example",
          themeTokens: {
            "--alcalen-primary": "#0f172a",
            "--alcalen-radius": "8px",
          },
          gzippedBytes: 18400,
          clsScore: 0,
          atomNodes: ["host-shell", "shadow-root", "slot-grid", "confirm-cta"],
          atomEdges: [
            { from: "host-shell", to: "shadow-root" },
            { from: "shadow-root", to: "slot-grid" },
            { from: "slot-grid", to: "confirm-cta" },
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
      atomId: string;
      renderMode: string;
      allowedOrigin: string;
      themeTokenCount: number;
      gzippedBytes: number;
      maxGzippedBytes: number;
      clsScore: number;
      targetClsScore: number;
      shadowDomIsolated: boolean;
      atomBundleDigest: string;
      scopedWidgetJwtAttestation: string;
      slaCompliant: boolean;
    };
    const expectedBudget = evaluateAtomBundleBudget({
      tenantId: "tenant-atom-1",
      atomId: "booker-slot-picker-v2",
      renderMode: "web_component_shadow_dom",
      allowedOrigin: "https://booking.customer.example",
      themeTokens: {
        "--alcalen-primary": "#0f172a",
        "--alcalen-radius": "8px",
      },
      gzippedBytes: 18400,
      clsScore: 0,
      signingSecret: SECRET,
    });

    expect(payload.featureId).toBe("R18-F45");
    expect(payload.contractVersion).toBe("internal.core.v1");
    expect(payload.atomId).toBe("booker-slot-picker-v2");
    expect(payload.renderMode).toBe("web_component_shadow_dom");
    expect(payload.allowedOrigin).toBe("https://booking.customer.example");
    expect(payload.themeTokenCount).toBe(2);
    expect(payload.gzippedBytes).toBe(18400);
    expect(payload.maxGzippedBytes).toBe(25600);
    expect(payload.clsScore).toBe(0);
    expect(payload.targetClsScore).toBe(0);
    expect(payload.shadowDomIsolated).toBe(true);
    expect(payload.atomBundleDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(payload.atomBundleDigest).toBe(expectedBudget.atomBundleDigest);
    expect(payload.scopedWidgetJwtAttestation).toMatch(/^[a-f0-9]{64}$/);
    expect(payload.scopedWidgetJwtAttestation).toBe(expectedBudget.scopedWidgetJwtAttestation);
    expect(payload.slaCompliant).toBe(true);

    const replayRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-atom-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f45-idem-sla-pass-1",
        },
        body: JSON.stringify({
          atomId: "booker-slot-picker-v2",
          renderMode: "web_component_shadow_dom",
          allowedOrigin: "https://booking.customer.example",
          themeTokens: {
            "--alcalen-primary": "#0f172a",
            "--alcalen-radius": "8px",
          },
          gzippedBytes: 18400,
          clsScore: 0,
        }),
      })
    );
    expect(replayRes.status).toBe(200);
    const replayed = (await replayRes.json()) as { data: { id: string }; deduplicated: boolean };
    expect(replayed.deduplicated).toBe(true);
    expect(replayed.data.id).toBe(created.data.id);

    const oversizedRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-atom-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f45-idem-sla-miss-2",
        },
        body: JSON.stringify({
          atomId: "heavy-calendar-embed",
          renderMode: "react_headless",
          allowedOrigin: "https://app.partner.example",
          themeTokens: { "--brand": "#2563eb" },
          gzippedBytes: 27100,
          clsScore: 0.04,
        }),
      })
    );
    expect(oversizedRes.status).toBe(201);
    const oversizedJson = (await oversizedRes.json()) as { data: { payloadJson: string } };
    const oversizedPayload = JSON.parse(oversizedJson.data.payloadJson) as {
      renderMode: string;
      shadowDomIsolated: boolean;
      slaCompliant: boolean;
    };
    expect(oversizedPayload.renderMode).toBe("react_headless");
    expect(oversizedPayload.shadowDomIsolated).toBe(false);
    expect(oversizedPayload.slaCompliant).toBe(false);

    const listRes = await handlers.GET(
      new Request(BASE_URL, { headers: bearer("tenant-atom-1", ["auditor"]) })
    );
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { data: { id: string }[] };
    expect(listed.data.length).toBe(2);

    const conflictRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-atom-1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 99, status: "DEPRECATED" }),
      })
    );
    expect(conflictRes.status).toBe(409);

    const patchRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-atom-1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: created.data.version,
          status: "PUBLISHED",
          gzippedBytes: 16200,
        }),
      })
    );
    expect(patchRes.status).toBe(200);

    const delRes = await handlers.DELETE(
      new Request(`${BASE_URL}?id=${created.data.id}`, {
        method: "DELETE",
        headers: bearer("tenant-atom-1", ["admin"]),
      })
    );
    expect(delRes.status).toBe(200);
    expect(ledger.length).toBeGreaterThanOrEqual(1);
  });

  it("enforces DB API key auth, 401 without credentials, 403 cross-tenant IDOR, and 400 DAG cycle rejection", async () => {
    const { handlers } = createAtomsSdkV2Harness();

    const unauth = await handlers.GET(new Request(BASE_URL));
    expect(unauth.status).toBe(401);

    const apiKeyCreate = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "x-api-key": RAW_API_KEY,
          "content-type": "application/json",
          "idempotency-key": "f45-apikey-create-1",
        },
        body: JSON.stringify({
          atomId: "inline-availability-chip",
          renderMode: "web_component_shadow_dom",
          allowedOrigin: "https://widgets.team42.example",
          themeTokens: { "--bg": "#ffffff" },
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
          atomId: "cyclic-atom",
          renderMode: "react_headless",
          allowedOrigin: "https://widgets.team42.example",
          themeTokens: {},
          atomNodes: ["slot-grid", "date-picker"],
          atomEdges: [
            { from: "slot-grid", to: "date-picker" },
            { from: "date-picker", to: "slot-grid" },
          ],
        }),
      })
    );
    expect(cyclicDag.status).toBe(400);
  });
});
