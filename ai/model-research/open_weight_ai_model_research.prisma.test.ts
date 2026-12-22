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
  createOpenWeightAiModelResearchPrismaRouteHandlers,
  verifyModelMatrixAttestation,
} from "./open_weight_ai_model_research_prisma_repository";

const SIGNING_SECRET = "alcalen-f79-open-weight-model-research-secret-012345";

function createTestDeps() {
  const rows = new Map<string, AlcalenStateRow>();
  const ledger: AlcalenUsageLedgerRow[] = [];

  const prisma: Pick<AlcalenBatch16PrismaClient, "alcalenAiModelResearchF79" | "alcalenUsageLedger"> = {
    alcalenAiModelResearchF79: {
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

  const handlers = createOpenWeightAiModelResearchPrismaRouteHandlers({
    prisma,
    signingSecret: SIGNING_SECRET,
    resolveAuth: async (req) => enforceAlcalenAuth(req, { signingSecret: SIGNING_SECRET }),
  });

  return { handlers, ledger };
}

describe("R18-F79 Open-Weight AI Model Research Prisma Route", () => {
  it("approves commercial-safe open-weight combos, verifies HMAC attestation, and enforces optimistic lock 409", async () => {
    const { handlers, ledger } = createTestDeps();
    const token = issueAlcalenBearerToken(
      { sub: "usr-79", tenantId: "tenant-79", roles: ["admin"] },
      SIGNING_SECRET
    );

    const createRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/open-weight-ai-model-registry", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-f79-001",
        },
        body: JSON.stringify({
          deploymentCombo: "enterprise_l40s",
          selectedModels: ["Qwen3-30B-A3B", "Qwen3.5-9B", "LightGBM", "Chronos-2", "Qwen3Guard-Stream"],
          sglangFsmJsonEnabled: true,
          estimatedCostPer1kBookingsUsd: 0.14,
          targetGrossMarginPct: 96.4,
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { data: AlcalenStateRow };
    const payload = JSON.parse(created.data.payloadJson) as Record<string, unknown>;
    expect(payload.featureId).toBe("R18-F79");
    expect(payload.catalogPolicyMatched).toBe(true);
    expect(payload.commercialLicenseVerified).toBe(false);
    expect(payload.unitEconomicsSlaMet).toBe(true);
    expect(
      verifyModelMatrixAttestation(
        "tenant-79",
        String(payload.matrixDigest),
        String(payload.attestationSignature),
        SIGNING_SECRET
      )
    ).toBe(true);

    const patchRes = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/open-weight-ai-model-registry", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 1, status: "BENCHMARKING" }),
      })
    );
    expect(patchRes.status).toBe(200);

    const staleRes = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/open-weight-ai-model-registry", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 1, status: "BENCHMARKING" }),
      })
    );
    expect(staleRes.status).toBe(409);

    const delRes = await handlers.DELETE(
      new Request(`https://alcalen.test/api/v2/alcalen/open-weight-ai-model-registry?id=${created.data.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(delRes.status).toBe(200);
    expect(ledger).toHaveLength(3);
  });

  it("hard-blocks quarantined non-commercial model weights with 400 QUARANTINED_MODEL_LICENSE", async () => {
    const { handlers } = createTestDeps();
    const token = issueAlcalenBearerToken(
      { sub: "usr-79", tenantId: "tenant-79", roles: ["admin"] },
      SIGNING_SECRET
    );

    const badRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/open-weight-ai-model-registry", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          deploymentCombo: "balanced_a40",
          selectedModels: ["Qwen3.5-9B", "TabPFN-3.5"],
        }),
      })
    );
    expect(badRes.status).toBe(400);
    const body = (await badRes.json()) as { error: { code: string } };
    expect(body.error.code).toBe("QUARANTINED_MODEL_LICENSE");
  });
});
