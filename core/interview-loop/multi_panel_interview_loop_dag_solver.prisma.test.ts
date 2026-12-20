import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createInterviewLoopSolverPrismaRouteHandlers,
  type InterviewLoopSolverPrismaDeps,
  solveInterviewLoop,
} from "./interview_loop_solver_prisma_repository";

const SECRET = "alcalen-f44-interview-loop-dag-solver-secret-2026-prod";

function createInterviewLoopHarness() {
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
  const deps: InterviewLoopSolverPrismaDeps = {
    prisma: {
      alcalenInterviewLoopPlanF44: delegate,
      alcalenUsageLedger: ledgerDelegate,
    },
    resolveAuth: createDbAlcalenAuthResolver({ prisma: authPrisma, signingSecret: SECRET }),
    signingSecret: SECRET,
  };
  return { handlers: createInterviewLoopSolverPrismaRouteHandlers(deps), rows, ledger };
}

describe("R18-F44 Multi-Panel Interview Loop DAG Solver Prisma Route Handlers", () => {
  it("solves multi-panel loops with breaks/shadows, enforces < 400ms SLA, idempotency, and 409 lock", async () => {
    const solved = solveInterviewLoop(
      [
        {
          panelId: "sys-design",
          leadInterviewerId: "eng-1",
          shadowInterviewerId: "eng-2",
          durationMinutes: 60,
        },
        { panelId: "coding", leadInterviewerId: "eng-3", durationMinutes: 45 },
      ],
      15
    );
    expect(solved.totalDurationMinutes).toBe(120);
    expect(solved.shadowPanelCount).toBe(1);
    expect(solved.relaxationSuggested).toBe(false);

    const { handlers, ledger } = createInterviewLoopHarness();
    const token = issueAlcalenBearerToken(
      { sub: "admin-44", tenantId: "tenant-loop-44", roles: ["admin"] },
      SECRET
    );
    const headers = {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "idempotency-key": "loop-44-key-1",
    };

    const payload = {
      requisitionId: "REQ-STAFF-ENG-2026",
      candidateRefHash: "cand_sha256_9981aa22cc44",
      panels: [
        { panelId: "p1", leadInterviewerId: "i1", shadowInterviewerId: "i2", durationMinutes: 45 },
        { panelId: "p2", leadInterviewerId: "i3", durationMinutes: 45 },
        { panelId: "p3", leadInterviewerId: "i4", durationMinutes: 60 },
      ],
      breakMinutesBetweenPanels: 15,
      candidatePiiTtlDays: 30,
      solveLatencyMs: 142,
    };

    const res1 = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/interview-loop-solver", {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      })
    );
    expect(res1.status).toBe(201);
    expect(res1.headers.get("cache-control")).toBe("no-store");
    const body1 = (await res1.json()) as { data: { id: string; payloadJson: string } };
    const parsed1 = JSON.parse(body1.data.payloadJson) as {
      totalDurationMinutes: number;
      slaCompliant: boolean;
      loopScheduleDigest: string;
    };
    expect(parsed1.totalDurationMinutes).toBe(180);
    expect(parsed1.slaCompliant).toBe(true);
    expect(parsed1.loopScheduleDigest).toHaveLength(64);
    expect(ledger.length).toBeGreaterThan(0);

    const replay = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/interview-loop-solver", {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      })
    );
    expect(replay.status).toBe(200);

    const patchOk = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/interview-loop-solver", {
        method: "PATCH",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ id: body1.data.id, expectedVersion: 1, status: "SOLVED" }),
      })
    );
    expect(patchOk.status).toBe(200);

    const patchConflict = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/interview-loop-solver", {
        method: "PATCH",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ id: body1.data.id, expectedVersion: 1, status: "RELAXED_SUGGESTION" }),
      })
    );
    expect(patchConflict.status).toBe(409);

    const delRes = await handlers.DELETE(
      new Request(`https://alcalen.test/api/v2/alcalen/interview-loop-solver?id=${body1.data.id}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${token}` },
      })
    );
    expect(delRes.status).toBe(200);
  });

  it("rejects unauthenticated (401), cross-tenant IDOR (403), and DAG cycle (400)", async () => {
    const { handlers } = createInterviewLoopHarness();
    const unauth = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/interview-loop-solver", { method: "GET" })
    );
    expect(unauth.status).toBe(401);

    const token = issueAlcalenBearerToken(
      { sub: "admin-44", tenantId: "tenant-loop-44", roles: ["admin"] },
      SECRET
    );
    const idor = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/interview-loop-solver?tenantId=tenant-other", {
        method: "GET",
        headers: { authorization: `Bearer ${token}` },
      })
    );
    expect(idor.status).toBe(403);

    const cycleRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/interview-loop-solver", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          requisitionId: "REQ-CYCLE",
          candidateRefHash: "cand_sha256_cycle_test",
          panels: [{ panelId: "p1", leadInterviewerId: "i1", durationMinutes: 30 }],
          loopNodes: ["p1", "p2"],
          loopEdges: [
            { from: "p1", to: "p2" },
            { from: "p2", to: "p1" },
          ],
        }),
      })
    );
    expect(cycleRes.status).toBe(400);
  });
});
