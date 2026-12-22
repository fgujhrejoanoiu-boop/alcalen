import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  type AutonomousAgentV2PrismaDeps,
  createAutonomousAgentV2PrismaRouteHandlers,
  evaluateBoundedPlanGraph,
} from "./autonomous_agent_v2_prisma_repository";

const SECRET = "alcalen-f35-autonomous-domain-agent-v2-secret-2026-prod";

function createAgentV2Harness() {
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
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (rows[i].tenantId === where.tenantId && (where.id === undefined || rows[i].id === where.id)) {
          rows.splice(i, 1);
        }
      }
      return { count: before - rows.length };
    },
  };
  const ledgerDelegate = {
    async create({ data }: { data: Omit<AlcalenUsageLedgerRow, "createdAt"> }) {
      const row: AlcalenUsageLedgerRow = { ...data, createdAt: new Date() };
      ledger.push(row);
      return row;
    },
    async findMany({ where }: { where: { tenantId: string; featureId?: string } }) {
      return ledger.filter(
        (l) =>
          l.tenantId === where.tenantId && (where.featureId === undefined || l.featureId === where.featureId)
      );
    },
  };
  const authPrisma = {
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
  const deps: AutonomousAgentV2PrismaDeps = {
    prisma: {
      alcalenAutonomousAgentRunF35: delegate,
      alcalenUsageLedger: ledgerDelegate,
    },
    resolveAuth: createDbAlcalenAuthResolver({ prisma: authPrisma, signingSecret: SECRET }),
    signingSecret: SECRET,
  };
  return { handlers: createAutonomousAgentV2PrismaRouteHandlers(deps), rows, ledger };
}

describe("R18-F35 Self-Optimizing Autonomous Domain Agent v2 Prisma Route Handlers", () => {
  it("enforces bounded ReAct plan-execute budgets, < 1.5s spin-up SLA, idempotency, and optimistic locking", async () => {
    const bounded = evaluateBoundedPlanGraph(
      [
        { stepId: "s1", phase: "plan", toolName: "slot_ranker", estimatedTokens: 1200 },
        { stepId: "s2", phase: "act", toolName: "calendar_propose", estimatedTokens: 900 },
      ],
      5,
      5000
    );
    expect(bounded.withinBounds).toBe(true);
    expect(bounded.consumedTokens).toBe(2100);

    const exceeded = evaluateBoundedPlanGraph(
      [{ stepId: "s1", phase: "plan", toolName: "heavy_llm", estimatedTokens: 6000 }],
      5,
      5000
    );
    expect(exceeded.withinBounds).toBe(false);
    expect(exceeded.haltReason).toBe("TOKEN_BUDGET_EXCEEDED");

    const { handlers, ledger } = createAgentV2Harness();
    const token = issueAlcalenBearerToken(
      { sub: "admin-35", tenantId: "tenant-agent-35", roles: ["admin"] },
      SECRET
    );
    const headers = {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "idempotency-key": "agent-v2-35-key-1",
    };

    const payload = {
      goalPrompt: "Optimize Q4 EMEA panel interview scheduling utilization",
      maxSteps: 6,
      tokenBudget: 12000,
      steps: [
        { stepId: "s1", phase: "plan", toolName: "availability_scan", estimatedTokens: 1400 },
        { stepId: "s2", phase: "act", toolName: "panel_rebalance", estimatedTokens: 1800 },
        { stepId: "s3", phase: "verify", toolName: "sla_check", estimatedTokens: 600 },
      ],
      sandboxSpinUpMs: 740,
    };

    const res1 = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/autonomous-agent-v2", {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      })
    );
    expect(res1.status).toBe(201);
    expect(res1.headers.get("cache-control")).toBe("no-store");
    const body1 = (await res1.json()) as { data: { id: string; payloadJson: string } };
    const parsed1 = JSON.parse(body1.data.payloadJson) as {
      slaCompliant: boolean;
      withinBounds: boolean;
      consumedTokens: number;
      estimatedTokens: number;
      executedSteps: number;
      executionTraceDigest: string;
    };
    expect(parsed1.slaCompliant).toBe(true);
    expect(parsed1.withinBounds).toBe(true);
    expect(parsed1.estimatedTokens).toBe(3800);
    expect(parsed1.consumedTokens).toBe(0);
    expect(parsed1.executedSteps).toBe(0);
    expect(parsed1.executionTraceDigest).toHaveLength(64);
    expect(ledger.length).toBeGreaterThan(0);

    const replay = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/autonomous-agent-v2", {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      })
    );
    expect(replay.status).toBe(200);

    const patchOk = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/autonomous-agent-v2", {
        method: "PATCH",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ id: body1.data.id, expectedVersion: 1, status: "BUDGET_HALTED" }),
      })
    );
    expect(patchOk.status).toBe(200);

    const patchConflict = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/autonomous-agent-v2", {
        method: "PATCH",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ id: body1.data.id, expectedVersion: 1, status: "BUDGET_HALTED" }),
      })
    );
    expect(patchConflict.status).toBe(409);

    const delRes = await handlers.DELETE(
      new Request(`https://alcalen.test/api/v2/alcalen/autonomous-agent-v2?id=${body1.data.id}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${token}` },
      })
    );
    expect(delRes.status).toBe(200);
  });

  it("rejects unauthenticated (401), cross-tenant IDOR (403), and DAG cycle (400)", async () => {
    const { handlers } = createAgentV2Harness();
    const unauth = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/autonomous-agent-v2", { method: "GET" })
    );
    expect(unauth.status).toBe(401);

    const token = issueAlcalenBearerToken(
      { sub: "admin-35", tenantId: "tenant-agent-35", roles: ["admin"] },
      SECRET
    );
    const idor = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/autonomous-agent-v2?tenantId=tenant-other", {
        method: "GET",
        headers: { authorization: `Bearer ${token}` },
      })
    );
    expect(idor.status).toBe(403);

    const cycleRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/autonomous-agent-v2", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          goalPrompt: "Cyclic plan check",
          steps: [{ stepId: "s1", phase: "plan", toolName: "noop", estimatedTokens: 100 }],
          planNodes: ["p1", "p2"],
          planEdges: [
            { from: "p1", to: "p2" },
            { from: "p2", to: "p1" },
          ],
        }),
      })
    );
    expect(cycleRes.status).toBe(400);
  });
});
