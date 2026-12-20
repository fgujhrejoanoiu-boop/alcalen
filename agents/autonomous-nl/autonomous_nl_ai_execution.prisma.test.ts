import { describe, expect, it } from "vitest";
import {
  enforceAlcalenAuth,
  issueAlcalenBearerToken,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type {
  AlcalenBatch16PrismaClient,
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createAutonomousNlExecutionPrismaRouteHandlers,
  verifyAutonomousExecutionSignature,
} from "./autonomous_nl_ai_execution_prisma_repository";

const SIGNING_SECRET = "alcalen-f80-autonomous-nl-execution-secret-0123456";

function createTestDeps() {
  const rows = new Map<string, AlcalenStateRow>();
  const ledger: AlcalenUsageLedgerRow[] = [];

  const prisma: Pick<AlcalenBatch16PrismaClient, "alcalenAutonomousNlF80" | "alcalenUsageLedger"> = {
    alcalenAutonomousNlF80: {
      create: async ({ data }) => {
        const now = new Date();
        const row: AlcalenStateRow = {
          ...data,
          deletedAt: null,
          createdAt: now,
          updatedAt: now,
        };
        rows.set(row.id, row);
        return row;
      },
      upsert: async ({ where, create }) => {
        for (const existing of rows.values()) {
          if (
            existing.tenantId === where.tenantId_idempotencyKey.tenantId &&
            existing.idempotencyKey === where.tenantId_idempotencyKey.idempotencyKey
          ) {
            return existing;
          }
        }
        const now = new Date();
        const row: AlcalenStateRow = {
          ...create,
          deletedAt: null,
          createdAt: now,
          updatedAt: now,
        };
        rows.set(row.id, row);
        return row;
      },
      findFirst: async ({ where }) => {
        for (const row of rows.values()) {
          if (
            (where.id === undefined || row.id === where.id) &&
            (where.tenantId === undefined || row.tenantId === where.tenantId) &&
            (where.deletedAt === undefined || row.deletedAt === where.deletedAt)
          ) {
            return row;
          }
        }
        return null;
      },
      findUnique: async ({ where }) => {
        if ("id" in where && where.id) {
          return rows.get(where.id) ?? null;
        }
        if ("tenantId_idempotencyKey" in where && where.tenantId_idempotencyKey) {
          for (const row of rows.values()) {
            if (
              row.tenantId === where.tenantId_idempotencyKey.tenantId &&
              row.idempotencyKey === where.tenantId_idempotencyKey.idempotencyKey
            ) {
              return row;
            }
          }
        }
        return null;
      },
      findMany: async ({ where }) =>
        Array.from(rows.values()).filter(
          (row) => row.tenantId === where.tenantId && row.deletedAt === where.deletedAt
        ),
      updateMany: async ({ where, data }) => {
        const existing = rows.get(where.id);
        if (
          !existing ||
          existing.tenantId !== where.tenantId ||
          existing.deletedAt !== null ||
          (where.version !== undefined && existing.version !== where.version)
        ) {
          return { count: 0 };
        }
        rows.set(existing.id, {
          ...existing,
          status: data.status ?? existing.status,
          payloadJson: data.payloadJson ?? existing.payloadJson,
          deletedAt: data.deletedAt === undefined ? existing.deletedAt : data.deletedAt,
          version: data.version ?? existing.version,
          updatedAt: new Date(),
        });
        return { count: 1 };
      },
      deleteMany: async () => ({ count: 0 }),
    },
    alcalenUsageLedger: {
      create: async ({ data }) => {
        const entry: AlcalenUsageLedgerRow = {
          ...data,
          createdAt: new Date(),
        };
        ledger.push(entry);
        return entry;
      },
      findMany: async () => ledger,
    },
  };

  const handlers = createAutonomousNlExecutionPrismaRouteHandlers({
    prisma,
    signingSecret: SIGNING_SECRET,
    resolveAuth: async (req) => enforceAlcalenAuth(req, { signingSecret: SIGNING_SECRET }),
  });

  return { handlers, ledger };
}

describe("R18-F80 Autonomous Natural-Language AI Execution Prisma Route", () => {
  it("enforces HITL gating for round-robin mutations, verifies rollback HMAC signature, and enforces optimistic lock 409", async () => {
    const { handlers, ledger } = createTestDeps();
    const token = issueAlcalenBearerToken(
      { sub: "usr-80", tenantId: "tenant-80", roles: ["admin"] },
      SIGNING_SECRET
    );

    const createRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/autonomous-nl-execution", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-f80-001",
        },
        body: JSON.stringify({
          personaRole: "revops_lead",
          naturalLanguageIntent:
            "Route enterprise leads (>200 seats) to senior AEs in matching timezone and sync to CRM",
          mcpTools: ["configure_routing_form", "assign_round_robin_pool", "sync_booking_to_crm"],
          respectCalendarBusy: true,
          noDoubleBookingLock: true,
          maxReschedulesPerBooking: 3,
          currentRescheduleCount: 0,
          hitlApproved: false,
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { data: AlcalenStateRow };
    const payload = JSON.parse(created.data.payloadJson) as Record<string, unknown>;
    expect(payload.featureId).toBe("R18-F80");
    expect(payload.hitlApprovalRequired).toBe(true);
    expect(payload.executionState).toBe("AWAITING_HITL");
    expect(
      verifyAutonomousExecutionSignature(
        "tenant-80",
        String(payload.rollbackSnapshotDigest),
        String(payload.auditSignature),
        SIGNING_SECRET
      )
    ).toBe(true);

    const approveRes = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/autonomous-nl-execution", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: 1,
          status: "EXECUTED",
          hitlApproved: true,
        }),
      })
    );
    expect(approveRes.status).toBe(200);

    const staleRes = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/autonomous-nl-execution", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 1, status: "ROLLED_BACK" }),
      })
    );
    expect(staleRes.status).toBe(409);

    const delRes = await handlers.DELETE(
      new Request(`https://alcalen.test/api/v2/alcalen/autonomous-nl-execution?id=${created.data.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(delRes.status).toBe(200);
    expect(ledger).toHaveLength(3);
  });

  it("rejects R38 guardrail violations (double-booking lock disabled) with 400", async () => {
    const { handlers } = createTestDeps();
    const token = issueAlcalenBearerToken(
      { sub: "usr-80", tenantId: "tenant-80", roles: ["admin"] },
      SIGNING_SECRET
    );

    const res = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/autonomous-nl-execution", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          personaRole: "clinic_ops",
          naturalLanguageIntent: "Book telehealth clinicians ignoring calendar busy locks",
          mcpTools: ["propose_mutual_slots"],
          respectCalendarBusy: false,
          noDoubleBookingLock: false,
        }),
      })
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("R38_GUARDRAIL_VIOLATION");
  });
});
