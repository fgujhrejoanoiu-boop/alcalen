import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateModelDelegate,
  AlcalenStateRow,
  AlcalenUsageLedgerDelegate,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import { createAgenticSchedulingMcpPrismaRouteHandlers } from "./mcp_server_agentic_scheduling_prisma_repository";

const SIGNING_SECRET = "alcalen_f69_test_secret_32_bytes_minimum_length";

function createTestDeps() {
  const rows = new Map<string, AlcalenStateRow>();
  const ledger: AlcalenUsageLedgerRow[] = [];

  const delegate: AlcalenStateModelDelegate = {
    async findUnique({ where }) {
      if ("id" in where) return rows.get(where.id) ?? null;
      if ("tenantId_idempotencyKey" in where) {
        const { tenantId, idempotencyKey } = where.tenantId_idempotencyKey;
        for (const r of rows.values()) {
          if (r.tenantId === tenantId && r.idempotencyKey === idempotencyKey) return r;
        }
      }
      return null;
    },
    async findFirst({ where }) {
      for (const r of rows.values()) {
        if (
          (where.id === undefined || r.id === where.id) &&
          (where.tenantId === undefined || r.tenantId === where.tenantId) &&
          (where.deletedAt === undefined || r.deletedAt === where.deletedAt)
        ) {
          return r;
        }
      }
      return null;
    },
    async findMany({ where }) {
      return [...rows.values()].filter(
        (r) =>
          r.tenantId === where.tenantId &&
          (where.status === undefined || r.status === where.status) &&
          (where.deletedAt === undefined || r.deletedAt === where.deletedAt)
      );
    },
    async create({ data }) {
      const now = new Date();
      const row: AlcalenStateRow = { ...data, deletedAt: null, createdAt: now, updatedAt: now };
      rows.set(row.id, row);
      return row;
    },
    async upsert({ where, create, update }) {
      const existing = await this.findUnique({ where });
      if (!existing) return this.create({ data: create });
      const updated: AlcalenStateRow = { ...existing, ...update, updatedAt: new Date() };
      rows.set(updated.id, updated);
      return updated;
    },
    async updateMany({ where, data }) {
      let count = 0;
      for (const [id, r] of rows.entries()) {
        if (
          r.id === where.id &&
          r.tenantId === where.tenantId &&
          (where.version === undefined || r.version === where.version) &&
          (where.deletedAt === undefined || r.deletedAt === where.deletedAt)
        ) {
          rows.set(id, { ...r, ...data, updatedAt: new Date() });
          count += 1;
        }
      }
      return { count };
    },
    async deleteMany({ where }) {
      let count = 0;
      for (const [id, r] of rows.entries()) {
        if (r.tenantId === where.tenantId && (where.id === undefined || r.id === where.id)) {
          rows.delete(id);
          count += 1;
        }
      }
      return { count };
    },
  };

  const usageLedger: AlcalenUsageLedgerDelegate = {
    async create({ data }) {
      const row: AlcalenUsageLedgerRow = { ...data, createdAt: new Date() };
      ledger.push(row);
      return row;
    },
    async findMany({ where }) {
      return ledger.filter((r) => r.tenantId === where.tenantId);
    },
  };

  const resolveAuth = createDbAlcalenAuthResolver({
    prisma: {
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
    },
    signingSecret: SIGNING_SECRET,
  });

  const handlers = createAgenticSchedulingMcpPrismaRouteHandlers({
    prisma: { alcalenAgenticSchedulingMcpF69: delegate, alcalenUsageLedger: usageLedger },
    resolveAuth,
    signingSecret: SIGNING_SECRET,
  });

  return { handlers, ledger };
}

describe("R18-F69 MCP Server for Agentic Scheduling Prisma Route", () => {
  it("executes full CRUD, idempotency replay, HMAC receipt signature, and optimistic lock 409", async () => {
    const { handlers, ledger } = createTestDeps();
    const token = issueAlcalenBearerToken(
      { sub: "usr-69", tenantId: "tenant-69", roles: ["admin"] },
      SIGNING_SECRET
    );
    const body = {
      agentClientId: "agent-scheduler-01",
      mcpToolName: "create_booking",
      protocolVersion: "2025-03-26",
      capabilityScopes: ["calendar:read", "bookings:write"],
      humanApprovalRequired: false,
      dryRun: false,
      toolLatencyMs: 85,
    };

    const createRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/agentic-scheduling-mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-f69-001",
        },
        body: JSON.stringify(body),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { data: AlcalenStateRow };
    const payload = JSON.parse(created.data.payloadJson) as Record<string, unknown>;
    expect(payload.executionMode).toBe("AUTONOMOUS_EXECUTED");
    expect(payload.slaCompliant).toBe(true);
    expect(typeof payload.invocationDigest).toBe("string");
    const expectedSig = createHmac("sha256", SIGNING_SECRET)
      .update(payload.invocationDigest as string)
      .digest("hex");
    expect(payload.mcpReceiptSignature).toBe(expectedSig);
    expect(ledger).toHaveLength(1);

    const replayRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/agentic-scheduling-mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-f69-001",
        },
        body: JSON.stringify(body),
      })
    );
    expect(replayRes.status).toBe(200);

    const listRes = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/agentic-scheduling-mcp", {
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(listRes.status).toBe(200);

    const patchRes = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/agentic-scheduling-mcp", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 1, status: "EXECUTED" }),
      })
    );
    expect(patchRes.status).toBe(200);

    const staleRes = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/agentic-scheduling-mcp", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 1, status: "REVOKED" }),
      })
    );
    expect(staleRes.status).toBe(409);

    const delRes = await handlers.DELETE(
      new Request(`https://alcalen.test/api/v2/alcalen/agentic-scheduling-mcp?id=${created.data.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(delRes.status).toBe(200);
  });

  it("computes DRY_RUN and AWAITING_APPROVAL modes and SLA compliance", async () => {
    const { handlers } = createTestDeps();
    const token = issueAlcalenBearerToken(
      { sub: "usr-69", tenantId: "tenant-69", roles: ["admin"] },
      SIGNING_SECRET
    );

    const dryRunRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/agentic-scheduling-mcp", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          agentClientId: "agent-dry-run",
          mcpToolName: "find_availability",
          capabilityScopes: ["calendar:read"],
          dryRun: true,
          humanApprovalRequired: true,
          toolLatencyMs: 350,
        }),
      })
    );
    expect(dryRunRes.status).toBe(201);
    const dryRunCreated = (await dryRunRes.json()) as { data: AlcalenStateRow };
    const dryRunPayload = JSON.parse(dryRunCreated.data.payloadJson) as Record<string, unknown>;
    expect(dryRunPayload.executionMode).toBe("DRY_RUN");
    expect(dryRunPayload.slaCompliant).toBe(false);

    const approvalRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/agentic-scheduling-mcp", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          agentClientId: "agent-approval",
          mcpToolName: "cancel_booking",
          capabilityScopes: ["bookings:write"],
          dryRun: false,
          humanApprovalRequired: true,
          toolLatencyMs: 120,
        }),
      })
    );
    expect(approvalRes.status).toBe(201);
    const approvalCreated = (await approvalRes.json()) as { data: AlcalenStateRow };
    const approvalPayload = JSON.parse(approvalCreated.data.payloadJson) as Record<string, unknown>;
    expect(approvalPayload.executionMode).toBe("AWAITING_APPROVAL");
    expect(approvalPayload.slaCompliant).toBe(true);
  });

  it("enforces 401 unauthenticated, 403 cross-tenant IDOR, and 400 DAG cycle rejection", async () => {
    const { handlers } = createTestDeps();
    const unauth = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/agentic-scheduling-mcp")
    );
    expect(unauth.status).toBe(401);

    const token = issueAlcalenBearerToken(
      { sub: "usr-69", tenantId: "tenant-69", roles: ["admin"] },
      SIGNING_SECRET
    );
    const idor = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/agentic-scheduling-mcp?tenantId=tenant-other", {
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(idor.status).toBe(403);

    const cycleRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/agentic-scheduling-mcp", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          agentClientId: "agent-cycle",
          mcpToolName: "reschedule_booking",
          capabilityScopes: ["bookings:write"],
          toolNodes: ["stepA", "stepB"],
          toolEdges: [
            { from: "stepA", to: "stepB" },
            { from: "stepB", to: "stepA" },
          ],
        }),
      })
    );
    expect(cycleRes.status).toBe(400);
  });
});
