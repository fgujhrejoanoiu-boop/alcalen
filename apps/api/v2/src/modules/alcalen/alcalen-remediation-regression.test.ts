import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { type AlcalenRole, enforceAlcalenAuth, issueAlcalenBearerToken } from "./alcalen-auth";
import type { AlcalenStateRow, AlcalenUsageLedgerRow } from "./alcalen-prisma-types";
import {
  deriveHkdfKey,
  hmacSha256Hex,
  isHttpsSafeUrl,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "./alcalen-resilience";
import {
  AlcalenDomainInvariantError,
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "./alcalen-route-handler";

const SIGNING_SECRET = "alcalen-remediation-regression-secret-0123456789";

function createHarness(options?: {
  burstCapacity?: number;
  failDbOnUpdate?: boolean;
  rejectOnCreate?: boolean;
}) {
  const rows = new Map<string, AlcalenStateRow>();
  const ledger: AlcalenUsageLedgerRow[] = [];
  const circuitBreaker = new TenantCircuitBreaker(2, 60_000);
  const rateLimiter = new TenantTokenBucketLimiter(options?.burstCapacity ?? 20, 1);

  const delegate = {
    findFirst: vi.fn(async ({ where }: { where: { id?: string; tenantId?: string; deletedAt?: null } }) => {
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
    }),
    findMany: vi.fn(async ({ where }: { where: { tenantId: string; deletedAt: null } }) =>
      Array.from(rows.values()).filter(
        (r) => r.tenantId === where.tenantId && r.deletedAt === where.deletedAt
      )
    ),
    findUnique: vi.fn(
      async ({
        where,
      }: {
        where: { id?: string; tenantId_idempotencyKey?: { tenantId: string; idempotencyKey: string } };
      }) => {
        if (where.id) return rows.get(where.id) ?? null;
        if (where.tenantId_idempotencyKey) {
          const { tenantId, idempotencyKey } = where.tenantId_idempotencyKey;
          return (
            Array.from(rows.values()).find(
              (r) => r.tenantId === tenantId && r.idempotencyKey === idempotencyKey
            ) ?? null
          );
        }
        return null;
      }
    ),
    upsert: vi.fn(
      async ({
        create,
      }: {
        where: { tenantId_idempotencyKey: { tenantId: string; idempotencyKey: string } };
        create: Omit<AlcalenStateRow, "id" | "version" | "createdAt" | "updatedAt">;
        update: Record<string, never>;
      }) => {
        const now = new Date();
        const row: AlcalenStateRow = {
          id: `rem_${rows.size + 1}`,
          ...create,
          deletedAt: create.deletedAt ?? null,
          version: 1,
          createdAt: now,
          updatedAt: now,
        };
        rows.set(row.id, row);
        return row;
      }
    ),
    updateMany: vi.fn(
      async ({
        where,
        data,
      }: {
        where: { id: string; tenantId: string; version?: number; deletedAt: null };
        data: Partial<Omit<AlcalenStateRow, "version">> & { version?: number | { increment: number } };
      }) => {
        if (options?.failDbOnUpdate) {
          throw new Error("Simulated PostgreSQL connection reset");
        }
        const existing = rows.get(where.id);
        if (
          !existing ||
          existing.tenantId !== where.tenantId ||
          existing.deletedAt !== null ||
          (where.version !== undefined && existing.version !== where.version)
        ) {
          return { count: 0 };
        }
        let nextVersion = existing.version;
        if (typeof data.version === "number") {
          nextVersion = data.version;
        } else if (data.version) {
          nextVersion = existing.version + data.version.increment;
        }
        const next: AlcalenStateRow = {
          ...existing,
          status: data.status ?? existing.status,
          payloadJson: data.payloadJson ?? existing.payloadJson,
          deletedAt: data.deletedAt === undefined ? existing.deletedAt : data.deletedAt,
          version: nextVersion,
          updatedAt: new Date(),
        };
        rows.set(existing.id, next);
        return { count: 1 };
      }
    ),
  };

  const usageDelegate = {
    create: vi.fn(async ({ data }: { data: Omit<AlcalenUsageLedgerRow, "id" | "createdAt"> }) => {
      const entry: AlcalenUsageLedgerRow = {
        id: `led_${ledger.length + 1}`,
        ...data,
        createdAt: new Date(),
      };
      ledger.push(entry);
      return entry;
    }),
  };

  const repository = new PrismaAlcalenStateRepository("R18-F01", delegate as never, usageDelegate as never);

  const resolveAuth = async (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) =>
    enforceAlcalenAuth(req, {
      signingSecret: SIGNING_SECRET,
    });

  const createSchema = z.object({
    title: z.string().min(2),
    weight: z.number().int().min(1),
    idempotencyKey: z.string().optional(),
  });
  const updateSchema = z.object({
    id: z.string().min(1),
    expectedVersion: z.number().int().min(1),
    status: z.string().optional(),
    title: z.string().min(2).optional(),
  });

  const handlers = createAlcalenFeatureRouteHandlers({
    featureId: "R18-F01",
    eventType: "alcalen.core.f01.regression",
    routePath: "/api/v2/alcalen/weighted-round-robin",
    signingSecret: SIGNING_SECRET,
    repository,
    resolveAuth,
    circuitBreaker,
    rateLimiter,
    createSchema,
    updateSchema,
    computeDomainPayload: (input) => {
      if (options?.rejectOnCreate) {
        throw new AlcalenDomainInvariantError(400, "INVARIANT_FAILED", "Domain invariant violated");
      }
      return { title: input.title, weight: input.weight, computedDigest: "digest-initial" };
    },
  });

  const token = issueAlcalenBearerToken(
    { sub: "user-rem-1", tenantId: "tenant-rem-1", roles: ["admin"] },
    SIGNING_SECRET
  );

  return { handlers, ledger, circuitBreaker, token };
}

describe("Alcalen Remediation Regression Suite (R18-F01..R18-F75)", () => {
  it("preserves existing domain payload fields and status on partial PATCH without data loss", async () => {
    const { handlers, token } = createHarness();
    const createRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/weighted-round-robin", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "rem-patch-merge-1",
        },
        body: JSON.stringify({ title: "Initial Routing", weight: 7 }),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { data: AlcalenStateRow };

    const pauseRes = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/weighted-round-robin", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 1, status: "PAUSED" }),
      })
    );
    expect(pauseRes.status).toBe(200);
    const paused = (await pauseRes.json()) as { data: AlcalenStateRow };
    expect(paused.data.status).toBe("PAUSED");

    const updateRes = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/weighted-round-robin", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 2, title: "Renamed Routing" }),
      })
    );
    expect(updateRes.status).toBe(200);
    const updated = (await updateRes.json()) as { data: AlcalenStateRow };
    expect(updated.data.status).toBe("PAUSED");
    const merged = JSON.parse(updated.data.payloadJson) as Record<string, unknown>;
    expect(merged.title).toBe("Renamed Routing");
    expect(merged.weight).toBe(7);
    expect(merged.computedDigest).toBe("digest-initial");
  });

  it("enforces 429 rate limits on PATCH and DELETE and records immutable DELETE ledger + CloudEvent", async () => {
    const { handlers, ledger, token } = createHarness({ burstCapacity: 3 });

    const createRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/weighted-round-robin", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Rate Limit Test", weight: 3 }),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { data: AlcalenStateRow };

    const patchRes = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/weighted-round-robin", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 1, title: "Updated" }),
      })
    );
    expect(patchRes.status).toBe(200);

    const delRes = await handlers.DELETE(
      new Request(`https://alcalen.test/api/v2/alcalen/weighted-round-robin?id=${created.data.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as {
      deleted: boolean;
      event: { type: string; signature: string };
    };
    expect(delBody.deleted).toBe(true);
    expect(delBody.event.type).toContain(".deleted");
    expect(ledger.some((row) => row.operation === "DELETE")).toBe(true);

    const limitedRes = await handlers.DELETE(
      new Request(`https://alcalen.test/api/v2/alcalen/weighted-round-robin?id=${created.data.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(limitedRes.status).toBe(429);
    expect(limitedRes.headers.get("X-Correlation-Id")).toBeTruthy();
    const limitedBody = (await limitedRes.json()) as { error: Record<string, unknown> };
    expect(limitedBody.error.retryable).toBe(true);
    expect(typeof limitedBody.error.correlation_id).toBe("string");
  });

  it("records circuit failure and returns [SES-2] 503 OWN18_PROVIDER_UNAVAILABLE on DB error", async () => {
    const { handlers, circuitBreaker, token } = createHarness({ failDbOnUpdate: true });
    const createRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/weighted-round-robin", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ title: "DB Failure Test", weight: 2 }),
      })
    );
    const created = (await createRes.json()) as { data: AlcalenStateRow };

    const fail1 = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/weighted-round-robin", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 1, title: "Boom 1" }),
      })
    );
    expect(fail1.status).toBe(503);
    const failBody = (await fail1.json()) as { error: Record<string, unknown> };
    expect(failBody.error.code).toBe("OWN18_PROVIDER_UNAVAILABLE");
    expect(failBody.error.retryable).toBe(true);
    expect(failBody.error.degraded_fallback_used).toBe(false);
    expect(typeof failBody.error.correlation_id).toBe("string");

    await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/weighted-round-robin", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 1, title: "Boom 2" }),
      })
    );
    expect(circuitBreaker.isOpen("tenant-rem-1")).toBe(true);
  });

  it("returns 400 on AlcalenDomainInvariantError and blocks unsafe SSRF URLs", async () => {
    const { handlers, token } = createHarness({ rejectOnCreate: true });
    const res = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/weighted-round-robin", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Invariant Test", weight: 1 }),
      })
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: Record<string, unknown> };
    expect(body.error.code).toBe("INVARIANT_FAILED");
    expect(body.error.retryable).toBe(false);

    expect(isHttpsSafeUrl("https://hooks.alcalen.example/events")).toBe(true);
    expect(isHttpsSafeUrl("http://hooks.alcalen.example/events")).toBe(false);
    expect(isHttpsSafeUrl("https://localhost:3000/hook")).toBe(false);
    expect(isHttpsSafeUrl("https://127.0.0.1/hook")).toBe(false);
    expect(isHttpsSafeUrl("https://169.254.169.254/latest/meta-data")).toBe(false);
    expect(isHttpsSafeUrl("https://10.0.0.1/internal")).toBe(false);

    const mac = hmacSha256Hex("secret-key", "tenant-1|payload");
    expect(mac).toMatch(/^[a-f0-9]{64}$/);
    const derived = deriveHkdfKey("master-secret", "salt-1", "alcalen:enc", 32);
    expect(derived.length).toBe(32);
  });
});
