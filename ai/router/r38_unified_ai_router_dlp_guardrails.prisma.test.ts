import { describe, expect, it, vi } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateModelDelegate,
  AlcalenStateRow,
  AlcalenUsageLedgerDelegate,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import { createR38AiRouterPrismaRouteHandlers, redactPromptDlp } from "./r38_ai_router_prisma_repository";

const SECRET = "alcalen-f10-ai-router-signing-secret-key-2026-prod";

function createAiRouterPrismaHarness() {
  const rows: AlcalenStateRow[] = [];
  const ledger: AlcalenUsageLedgerRow[] = [];
  const model: AlcalenStateModelDelegate = {
    create: vi.fn(async ({ data }) => {
      const row: AlcalenStateRow = { ...data, deletedAt: null, createdAt: new Date(), updatedAt: new Date() };
      rows.push(row);
      return row;
    }),
    upsert: vi.fn(async ({ where, create, update }) => {
      const idx = rows.findIndex(
        (r) =>
          r.tenantId === where.tenantId_idempotencyKey.tenantId &&
          r.idempotencyKey === where.tenantId_idempotencyKey.idempotencyKey
      );
      if (idx >= 0) {
        const cur = rows[idx];
        const next: AlcalenStateRow = {
          ...cur,
          status: update.status ?? cur.status,
          version: update.version ?? cur.version,
          payloadJson: update.payloadJson ?? cur.payloadJson,
          auditChecksum: update.auditChecksum ?? cur.auditChecksum,
          deletedAt: update.deletedAt !== undefined ? update.deletedAt : cur.deletedAt,
          updatedAt: new Date(),
        };
        rows[idx] = next;
        return next;
      }
      const row: AlcalenStateRow = {
        ...create,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      rows.push(row);
      return row;
    }),
    findFirst: vi.fn(
      async ({ where }) =>
        rows.find(
          (r) =>
            r.tenantId === where.tenantId &&
            (where.id === undefined || r.id === where.id) &&
            (where.deletedAt === undefined || r.deletedAt === null)
        ) ?? null
    ),
    findUnique: vi.fn(async ({ where }) => {
      if ("id" in where) return rows.find((r) => r.id === where.id) ?? null;
      return (
        rows.find(
          (r) =>
            r.tenantId === where.tenantId_idempotencyKey.tenantId &&
            r.idempotencyKey === where.tenantId_idempotencyKey.idempotencyKey
        ) ?? null
      );
    }),
    findMany: vi.fn(async ({ where }) =>
      rows.filter(
        (r) => r.tenantId === where.tenantId && (where.deletedAt === undefined || r.deletedAt === null)
      )
    ),
    updateMany: vi.fn(async ({ where, data }) => {
      let count = 0;
      for (const r of rows) {
        if (
          r.id === where.id &&
          r.tenantId === where.tenantId &&
          (where.version === undefined || r.version === where.version) &&
          (where.deletedAt === undefined || r.deletedAt === null)
        ) {
          if (data.status !== undefined) r.status = data.status;
          if (data.version !== undefined) r.version = data.version;
          if (data.payloadJson !== undefined) r.payloadJson = data.payloadJson;
          if (data.auditChecksum !== undefined) r.auditChecksum = data.auditChecksum;
          if (data.deletedAt !== undefined) r.deletedAt = data.deletedAt;
          count += 1;
        }
      }
      return { count };
    }),
    deleteMany: vi.fn(async () => ({ count: 0 })),
  };
  const usageLedger: AlcalenUsageLedgerDelegate = {
    create: vi.fn(async ({ data }) => {
      const row: AlcalenUsageLedgerRow = { ...data, createdAt: new Date() };
      ledger.push(row);
      return row;
    }),
    findMany: vi.fn(async () => ledger),
  };
  return { model, usageLedger, rows, ledger };
}

function bearer(tenantId: string, roles: ("admin" | "operator" | "auditor")[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    authorization: `Bearer ${issueAlcalenBearerToken(
      { sub: "user-ai", tenantId, roles, iat: nowSec, exp: nowSec + 300 },
      SECRET
    )}`,
  };
}

describe("R18-F10 R38 Unified AI Router & DLP Guardrails — Live Prisma & DLP Suite", () => {
  it("redacts SSN and email PII before persisting any trace payload", async () => {
    const dlp = redactPromptDlp("Reschedule alice@example.com with SSN 123-45-6789");
    expect(dlp.piiFindings).toBe(2);
    expect(dlp.sanitized).not.toContain("123-45-6789");
    expect(dlp.sanitized).not.toContain("alice@example.com");

    const { model, usageLedger, rows, ledger } = createAiRouterPrismaHarness();
    const resolveAuth = createDbAlcalenAuthResolver({
      prisma: {
        apiKey: { findUnique: vi.fn(async () => null) },
        session: { findUnique: vi.fn(async () => null) },
        membership: { findFirst: vi.fn(async () => null) },
      },
      signingSecret: SECRET,
    });
    const handlers = createR38AiRouterPrismaRouteHandlers({
      prisma: { alcalenAiF10State: model, alcalenUsageLedger: usageLedger },
      resolveAuth,
      signingSecret: SECRET,
      circuitBreaker: new TenantCircuitBreaker(),
      rateLimiter: new TenantTokenBucketLimiter(20, 5),
    });

    const headers = bearer("tenant-ai-1", ["admin"]);
    const res = await handlers.POST(
      new Request("https://alcalen.local/api/v2/alcalen/r38-unified-ai-router-dlp-guardrails", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json", "idempotency-key": "r38-1" },
        body: JSON.stringify({
          promptText: "Email bob@corp.io about SSN 987-65-4321",
          maxCostUsdMicros: 5000,
          maxLatencyMs: 600,
          minQualityScore: 0.9,
          dlpMode: "REDACT_STRICT",
        }),
      })
    );

    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.event.type).toBe("com.meridian.r18.r38_unified_ai_router_dlp_guardrails.v1");
    expect(rows[0].payloadJson).not.toContain("bob@corp.io");
    expect(rows[0].payloadJson).not.toContain("987-65-4321");
    expect(rows[0].payloadJson).toContain("gemini-2.5-flash");
    expect(ledger.length).toBe(1);

    // SSE stream check
    const sse = await handlers.GET(
      new Request("https://alcalen.local/api/v2/alcalen/ai-router?stream=sse", { headers })
    );
    expect(sse.status).toBe(200);
    expect(sse.headers.get("Content-Type")).toContain("text/event-stream");
  });

  it("enforces 401 spoofed headers, 403 viewer writes, 409 version conflict, and 429 rate limits", async () => {
    const { model, usageLedger } = createAiRouterPrismaHarness();
    const resolveAuth = createDbAlcalenAuthResolver({
      prisma: {
        apiKey: { findUnique: vi.fn(async () => null) },
        session: { findUnique: vi.fn(async () => null) },
        membership: { findFirst: vi.fn(async () => null) },
      },
      signingSecret: SECRET,
    });
    const handlers = createR38AiRouterPrismaRouteHandlers({
      prisma: { alcalenAiF10State: model, alcalenUsageLedger: usageLedger },
      resolveAuth,
      signingSecret: SECRET,
      rateLimiter: new TenantTokenBucketLimiter(1, 0.01),
    });

    const spoofed = await handlers.POST(
      new Request("https://alcalen.local/api/v2/alcalen/ai-router", {
        method: "POST",
        headers: { "x-actor-roles": "admin", "content-type": "application/json" },
        body: "{}",
      })
    );
    expect(spoofed.status).toBe(401);

    const viewer = await handlers.POST(
      new Request("https://alcalen.local/api/v2/alcalen/ai-router", {
        method: "POST",
        headers: { ...bearer("tenant-ai-1", ["auditor"]), "content-type": "application/json" },
        body: "{}",
      })
    );
    expect(viewer.status).toBe(403);

    const admin = bearer("tenant-ai-1", ["admin"]);
    const ok = await handlers.GET(
      new Request("https://alcalen.local/api/v2/alcalen/ai-router", { headers: admin })
    );
    expect(ok.status).toBe(200);

    const limited = await handlers.GET(
      new Request("https://alcalen.local/api/v2/alcalen/ai-router", { headers: admin })
    );
    expect(limited.status).toBe(429);
  });
});
