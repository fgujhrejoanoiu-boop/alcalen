import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import {
  createMcpGatewayPrismaRouteHandlers,
  resolveApprovalState,
  validateToolSchemaParameters,
  verifyR22CapabilityToken,
} from "./mcp_gateway_prisma_repository";

const SECRET = "alcalen-f12-mcp-gateway-signing-secret-2026-prod";

function createMcpPrismaHarness() {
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

function authHeaders(tenantId: string, roles: ("admin" | "operator" | "auditor" | "member")[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    authorization: `Bearer ${issueAlcalenBearerToken(
      { sub: `user-${tenantId}`, tenantId, roles, iat: nowSec, exp: nowSec + 300 },
      SECRET
    )}`,
  };
}

function createTestHandlers() {
  const harness = createMcpPrismaHarness();
  const resolveAuth = createDbAlcalenAuthResolver({
    prisma: {
      apiKey: { findUnique: vi.fn(async () => null) },
      session: { findUnique: vi.fn(async () => null) },
      membership: { findFirst: vi.fn(async () => null) },
    },
    signingSecret: SECRET,
  });
  const handlers = createMcpGatewayPrismaRouteHandlers({
    prisma: {
      alcalenMcpToolInvocationF12: harness.model,
      alcalenUsageLedger: harness.usageLedger,
    },
    resolveAuth,
    signingSecret: SECRET,
    circuitBreaker: new TenantCircuitBreaker(),
    rateLimiter: new TenantTokenBucketLimiter(30, 10),
  });
  return { handlers, ...harness };
}

const BASE_TOOL_SCHEMA = {
  type: "object" as const,
  required: ["bookingId", "notifyHost"],
  properties: {
    bookingId: { type: "string" as const, description: "Booking UUID" },
    notifyHost: { type: "boolean" as const, description: "Send host notification" },
    delayMinutes: { type: "number" as const, description: "Optional reschedule offset" },
  },
  additionalProperties: false as const,
};

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const boundTool = {
  tenantId: "org-42",
  actorId: "user-org-42",
  serverId: "mcp-calendar-01",
  toolName: "reschedule_booking",
};
const highGrant = {
  ...boundTool,
  toolVersion: "2.1.0",
  scope: "mcp:bookings:write",
  tokenHash: digest("r22-capability-secret-token-alpha-001"),
  riskTier: "high",
  schemaHash: digest(JSON.stringify(BASE_TOOL_SCHEMA)),
  expiresAt: new Date(Date.now() + 600000).toISOString(),
};
beforeEach(() => {
  vi.stubEnv(
    "ALCALEN_MCP_GRANTS",
    JSON.stringify([
      highGrant,
      {
        ...highGrant,
        tokenHash: digest("r22-capability-secret-token-tenantA"),
        toolVersion: "1.0.0",
        riskTier: "low",
      },
    ])
  );
});
afterEach(() => vi.unstubAllEnvs());
it("revokes tool access by expiry, registry removal or principal change", () => {
  const params = {
    ...boundTool,
    toolVersion: "2.1.0",
    capabilityToken: "r22-capability-secret-token-alpha-001",
    requiredScope: highGrant.scope,
    schemaFingerprint: highGrant.schemaHash,
    riskTier: "high" as const,
  };
  expect(verifyR22CapabilityToken(params).authorized).toBe(true);
  for (const raw of [
    "[]",
    "{",
    JSON.stringify([highGrant, highGrant]),
    JSON.stringify([{ ...highGrant, expiresAt: new Date(0).toISOString() }]),
  ])
    expect(verifyR22CapabilityToken(params, raw).authorized).toBe(false);
  for (const change of [
    { actorId: "another" },
    { tenantId: "other" },
    { schemaFingerprint: "wrong" },
    { requiredScope: "mcp:*" },
    { toolVersion: "2.1.1" },
  ])
    expect(verifyR22CapabilityToken({ ...params, ...change }).authorized).toBe(false);
});
describe("R18-F12 Typed MCP Server & Tool-Schema Contract — Live Prisma & Route Suite", () => {
  it("validates JSON-Schema parameters, SHA-256 capability tokens, and approval states", () => {
    const ok = validateToolSchemaParameters(BASE_TOOL_SCHEMA, {
      bookingId: "bk-101",
      notifyHost: true,
      delayMinutes: 15,
    });
    expect(ok.valid).toBe(true);

    const bad = validateToolSchemaParameters(BASE_TOOL_SCHEMA, {
      bookingId: 123,
      extraField: "nope",
    });
    expect(bad.valid).toBe(false);
    expect(bad.errors.length).toBeGreaterThanOrEqual(2);

    const cap = verifyR22CapabilityToken({
      ...boundTool,
      toolVersion: "2.1.0",
      capabilityToken: "r22-capability-secret-token-alpha-001",
      requiredScope: highGrant.scope,
      schemaFingerprint: highGrant.schemaHash,
      riskTier: "high",
    });
    expect(cap.authorized).toBe(true);
    expect(cap.capabilityTokenDigest).toMatch(/^[a-f0-9]{64}$/);

    expect(resolveApprovalState("low")).toBe("AUTO_APPROVED");
    expect(resolveApprovalState("medium", true)).toBe("PENDING_APPROVAL");
    expect(resolveApprovalState("high")).toBe("PENDING_APPROVAL");
  });

  it("handles POST/GET/PATCH/DELETE lifecycle, schema validation, HITL approval, 409 lock, and immutable ledger", async () => {
    const { handlers, ledger } = createTestHandlers();
    const headers = authHeaders("org-42", ["admin"]);
    const rawToken = "r22-capability-secret-token-alpha-001";

    const invalidSchemaRes = await handlers.handlePost(
      new Request("https://alcalen.local/api/v2/alcalen/mcp-gateway", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          serverId: "mcp-calendar-01",
          toolName: "reschedule_booking",
          toolSchema: BASE_TOOL_SCHEMA,
          arguments: { bookingId: "bk-1" },
          capabilityToken: rawToken,
          requiredScope: "mcp:bookings:write",
          grantedScopes: ["mcp:bookings:write"],
          riskTier: "low",
        }),
      })
    );
    expect(invalidSchemaRes.status).toBe(400);

    const highRiskPayload = {
      serverId: "mcp-calendar-01",
      toolName: "reschedule_booking",
      toolVersion: "2.1.0",
      toolSchema: BASE_TOOL_SCHEMA,
      arguments: { bookingId: "bk-42", notifyHost: true, delayMinutes: 30 },
      capabilityToken: rawToken,
      requiredScope: "mcp:bookings:write",
      grantedScopes: ["mcp:bookings:write"],
      riskTier: "high",
    };

    const createRes = await handlers.handlePost(
      new Request("https://alcalen.local/api/v2/alcalen/typed-mcp-server-tool-schema-contract", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json", "idempotency-key": "mcp-inv-1" },
        body: JSON.stringify(highRiskPayload),
      })
    );
    expect(createRes.status).toBe(201);
    const created = await createRes.json();
    expect(created.event.type).toBe("com.meridian.r18.typed_mcp_server_tool_schema_contract.v1");
    expect(created.data.payloadJson).not.toContain(rawToken);
    const parsedPayload = JSON.parse(created.data.payloadJson);
    expect(parsedPayload.contractVersion).toBe("contracts.mcp.gateway.v1");
    expect(parsedPayload.approvalState).toBe("PENDING_APPROVAL");
    expect(parsedPayload.capabilityTokenDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(ledger.length).toBe(1);

    const dupRes = await handlers.handlePost(
      new Request("https://alcalen.local/api/v2/alcalen/mcp-gateway", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json", "idempotency-key": "mcp-inv-1" },
        body: JSON.stringify(highRiskPayload),
      })
    );
    expect(dupRes.status).toBe(200);
    expect((await dupRes.json()).deduplicated).toBe(true);
    expect(ledger.length).toBe(1);

    const getRes = await handlers.handleGet(
      new Request(`https://alcalen.local/api/v2/alcalen/mcp-gateway?id=${created.data.id}`, {
        method: "GET",
        headers,
      })
    );
    expect(getRes.status).toBe(200);

    const reviewer = {
      authorization:
        "Bearer " +
        issueAlcalenBearerToken(
          { sub: "independent-reviewer", tenantId: "org-42", roles: ["admin"] },
          SECRET
        ),
    };
    const approveRes = await handlers.handlePatch(
      new Request("https://alcalen.local/api/v2/alcalen/mcp-gateway", {
        method: "PATCH",
        headers: { ...reviewer, "content-type": "application/json" },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: 1,
          status: "APPROVED",
          approvalDecision: "APPROVE",
          reviewerNote: "Verified by on-call operator",
          reviewedArguments: highRiskPayload.arguments,
        }),
      })
    );
    expect(approveRes.status).toBe(200);
    const approved = (await approveRes.json()).data;
    expect(approved.version).toBe(2);
    expect(JSON.parse(approved.payloadJson)).toMatchObject({
      reviewedBy: "independent-reviewer",
      approvalState: "APPROVED",
      requesterId: "user-org-42",
    });
    expect(ledger.length).toBe(2);

    const conflictRes = await handlers.handlePatch(
      new Request("https://alcalen.local/api/v2/alcalen/mcp-gateway", {
        method: "PATCH",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 1, status: "REJECTED" }),
      })
    );
    expect(conflictRes.status).toBe(409);

    const deleteRes = await handlers.handleDelete(
      new Request(`https://alcalen.local/api/v2/alcalen/mcp-gateway?id=${created.data.id}`, {
        method: "DELETE",
        headers,
      })
    );
    expect(deleteRes.status).toBe(200);
    expect(ledger.length).toBe(3);
  });

  it("enforces fail-closed 401/403, cross-tenant IDOR isolation, 400 DAG cycle rejection, and SSE stream", async () => {
    const { handlers } = createTestHandlers();
    const tenantA = authHeaders("org-42", ["admin"]);
    const tenantB = authHeaders("org-99", ["admin"]);
    const auditorA = authHeaders("org-42", ["auditor"]);

    const unauth = await handlers.handleGet(
      new Request("https://alcalen.local/api/v2/alcalen/mcp-gateway", { method: "GET" })
    );
    expect(unauth.status).toBe(401);

    const forbidden = await handlers.handlePost(
      new Request("https://alcalen.local/api/v2/alcalen/mcp-gateway", {
        method: "POST",
        headers: { ...auditorA, "content-type": "application/json" },
        body: JSON.stringify({
          serverId: "mcp-calendar-01",
          toolName: "reschedule_booking",
          toolSchema: BASE_TOOL_SCHEMA,
          arguments: { bookingId: "bk-9", notifyHost: false },
          capabilityToken: "r22-capability-secret-token-auditor",
          requiredScope: "mcp:bookings:write",
          grantedScopes: ["mcp:bookings:write"],
          riskTier: "low",
        }),
      })
    );
    expect(forbidden.status).toBe(403);

    const createRes = await handlers.handlePost(
      new Request("https://alcalen.local/api/v2/alcalen/mcp-gateway", {
        method: "POST",
        headers: { ...tenantA, "content-type": "application/json" },
        body: JSON.stringify({
          serverId: "mcp-calendar-01",
          toolName: "reschedule_booking",
          toolSchema: BASE_TOOL_SCHEMA,
          arguments: { bookingId: "bk-10", notifyHost: false },
          capabilityToken: "r22-capability-secret-token-tenantA",
          requiredScope: "mcp:bookings:write",
          grantedScopes: ["mcp:bookings:write"],
          riskTier: "low",
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const createdA = await createRes.json();

    const idorGet = await handlers.handleGet(
      new Request(`https://alcalen.local/api/v2/alcalen/mcp-gateway?id=${createdA.data.id}`, {
        method: "GET",
        headers: tenantB,
      })
    );
    expect(idorGet.status).toBe(404);

    const idorDelete = await handlers.handleDelete(
      new Request(`https://alcalen.local/api/v2/alcalen/mcp-gateway?id=${createdA.data.id}`, {
        method: "DELETE",
        headers: tenantB,
      })
    );
    expect(idorDelete.status).toBe(404);

    const cyclicRes = await handlers.handlePost(
      new Request("https://alcalen.local/api/v2/alcalen/mcp-gateway", {
        method: "POST",
        headers: { ...tenantA, "content-type": "application/json" },
        body: JSON.stringify({
          serverId: "mcp-calendar-01",
          toolName: "reschedule_booking",
          toolSchema: BASE_TOOL_SCHEMA,
          arguments: { bookingId: "bk-11", notifyHost: true },
          capabilityToken: "r22-capability-secret-token-cycle",
          requiredScope: "mcp:bookings:write",
          grantedScopes: ["mcp:bookings:write"],
          riskTier: "medium",
          workflowNodes: ["stepA", "stepB"],
          workflowEdges: [
            { from: "stepA", to: "stepB" },
            { from: "stepB", to: "stepA" },
          ],
        }),
      })
    );
    expect(cyclicRes.status).toBe(400);

    const sseRes = await handlers.handleGet(
      new Request("https://alcalen.local/api/v2/alcalen/mcp-gateway?stream=sse", {
        method: "GET",
        headers: tenantA,
      })
    );
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    const sseText = await sseRes.text();
    expect(sseText).toContain("event: progress");
    expect(sseText).toContain("event: snapshot");
  });
});
