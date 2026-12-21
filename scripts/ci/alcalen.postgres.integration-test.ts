import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { prisma } from "@calcom/prisma";
import { encode } from "next-auth/jwt";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { sha256Hex } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import type {
  AlcalenBatch3PrismaClient,
  AlcalenStateModelDelegate,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";
import {
  getSingleFeatureRouteHandlers,
  resetSingleFeatureRouteHandlersForTests,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-single-feature-runtime";
import { createBatch3CrudClient } from "../../apps/web/components/alcalen/AlcalenBatch3CrudClient";

const secret = randomBytes(32).toString("hex");
const sessionSecret = randomBytes(32).toString("hex");
const tenantId = `test-${randomUUID()}`;
const url = "http://localhost/api/v2/alcalen/telemetry-metering";
const token = issueAlcalenBearerToken({ sub: "tester", roles: ["admin"], tenantId }, secret);
const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
const route = getSingleFeatureRouteHandlers<AlcalenBatch3PrismaClient>("f11", (deps) => {
  const repo = new PrismaAlcalenStateRepository(
    "R18-F11",
    deps.prisma.alcalenTelemetrySloWindowF11,
    deps.prisma.alcalenUsageLedger
  );
  return createAlcalenFeatureRouteHandlers({
    ...deps,
    repository: repo,
    featureId: "R18-F11",
    eventType: "com.meridian.r18.telemetry.v1",
    routePath: new URL(url).pathname,
    createSchema: z.object({ name: z.string().min(1), sample: z.number().min(0).max(1) }),
    updateSchema: z.object({
      id: z.string(),
      status: z.string(),
      expectedVersion: z.number().int(),
      name: z.string(),
    }),
  });
});

function create(key: string, sample = 0.4) {
  return route.POST(
    new Request(url, {
      method: "POST",
      headers: { ...headers, "idempotency-key": key },
      body: JSON.stringify({ sample, name: "route" }),
    })
  );
}

beforeAll(() => {
  if (!runtimeEnv.DATABASE_URL || runtimeEnv.DATABASE_URL !== runtimeEnv.ALCALEN_TEST_DATABASE_URL) {
    throw new Error(
      "Point DATABASE_URL and ALCALEN_TEST_DATABASE_URL at the same disposable PostgreSQL database"
    );
  }
  vi.stubEnv("ALCALEN_SIGNING_SECRET", secret);
  vi.stubEnv("NEXTAUTH_SECRET", sessionSecret);
  vi.stubEnv("NEXTAUTH_URL", new URL(url).origin);
});
afterAll(async () => {
  resetSingleFeatureRouteHandlersForTests();
  vi.unstubAllEnvs();
  await prisma.$disconnect();
});

const stateModels = Object.keys(prisma)
  .filter((name) => /^alcalen.*F\d{2}(State)?$/.test(name))
  .sort();

describe("Alcalen generated state delegates", () => {
  it("covers exactly one model for each of the 80 features", () => {
    const numbers = stateModels.map((name) => Number(name.match(/F(\d{2})(State)?$/)?.[1]));
    expect(numbers.sort((a, b) => a - b)).toEqual(Array.from({ length: 80 }, (_, i) => i + 1));
  });

  it.each(stateModels)("persists checksums, unique retries and versions through %s", async (modelName) => {
    const featureId = `R18-F${modelName.match(/F(\d{2})(State)?$/)?.[1]}`;
    const model: AlcalenStateModelDelegate = Reflect.get(prisma, modelName);
    const repo = new PrismaAlcalenStateRepository(featureId, model, prisma.alcalenUsageLedger);
    const input = { tenantId, idempotencyKey: randomUUID(), status: "ACTIVE", payload: { name: "München" } };
    const { record, deduplicated } = await repo.createOrDeduplicate(input);
    expect(deduplicated).toBe(false);
    expect(record.auditChecksum).toMatch(/^[a-f0-9]{64}$/);
    expect(await repo.createOrDeduplicate(input)).toMatchObject({
      record: { id: record.id, version: 1 },
      deduplicated: true,
    });
    expect(await repo.findActiveById(`${tenantId}-other`, record.id)).toBeNull();
    const edit = { tenantId, id: record.id, expectedVersion: 1, payload: { name: "東京" } };
    const result = await repo.updateWithOptimisticLock(edit);
    expect(result.updated).toBe(true);
    if (!result.updated) throw new Error(result.reason);
    expect(result.record.version).toBe(2);
    expect(result.record.auditChecksum).toMatch(/^[a-f0-9]{64}$/);
    expect(result.record.auditChecksum).not.toBe(record.auditChecksum);
    expect(await repo.updateWithOptimisticLock(edit)).toEqual({ updated: false, reason: "VERSION_CONFLICT" });
    await expect(repo.softDelete(tenantId, record.id, 1)).rejects.toMatchObject({ status: 409 });
    expect(await repo.softDelete(tenantId, record.id, 2)).toBe(true);
    expect(await repo.findActiveById(tenantId, record.id)).toBeNull();
  });
});

describe("Alcalen HTTP and PostgreSQL", () => {
  it("serializes concurrent retries, rejects conflicting inputs and records one immutable unit", async () => {
    const key = randomUUID();
    const results = await Promise.all([create(key), create(key), create(key)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 201]);
    const bodies = await Promise.all(results.map((r) => r.json()));
    expect(new Set(bodies.map((body) => body.data.id)).size).toBe(1);
    expect((await create(key, 0.8)).status).toBe(409);
    const rows = await prisma.alcalenUsageLedger.findMany({
      where: { tenantId },
      select: { id: true, unitsConsumed: true },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].unitsConsumed).toBe(1);
    await expect(
      prisma.alcalenUsageLedger.update({ where: { id: rows[0].id }, data: { unitsConsumed: 2 } })
    ).rejects.toThrow(/append-only/);
    await expect(prisma.alcalenUsageLedger.delete({ where: { id: rows[0].id } })).rejects.toThrow(
      /append-only/
    );
  });
  it("rolls back state and receipt when metering fails", async () => {
    const key = randomUUID();
    const failing = getSingleFeatureRouteHandlers<AlcalenBatch3PrismaClient>("failure", (deps) => {
      const repository = new PrismaAlcalenStateRepository(
        "R18-F11",
        deps.prisma.alcalenTelemetrySloWindowF11,
        deps.prisma.alcalenUsageLedger
      );
      const record = repository.recordImmutableUsage.bind(repository);
      repository.recordImmutableUsage = (usage) => record({ ...usage, unitsConsumed: 2 ** 40 });
      return createAlcalenFeatureRouteHandlers({
        ...deps,
        repository,
        featureId: "R18-F11",
        routePath: new URL(url).pathname,
        eventType: "test.rollback",
        createSchema: z.object({ name: z.string() }),
        updateSchema: z.object({ id: z.string() }),
      });
    });
    const response = await failing.POST(
      new Request(url, {
        method: "POST",
        headers: { ...headers, "idempotency-key": key },
        body: JSON.stringify({ name: "rollback" }),
      })
    );
    expect(response.status).toBe(503);
    expect((await response.json()).error.message).toBe("Persistence layer unavailable");
    expect(await prisma.alcalenCreateReceipt.count({ where: { tenantId, idempotencyKey: key } })).toBe(0);
    expect(
      await prisma.alcalenTelemetrySloWindowF11.count({ where: { tenantId, idempotencyKey: key } })
    ).toBe(0);
  });
  it("resolves prefixed Cal keys and chunked NextAuth cookies, rejects cross-site writes and revoked memberships", async () => {
    const key = randomBytes(16).toString("hex");
    const user = await prisma.user.create({
      data: { email: `${key}@example.invalid` },
      select: { id: true },
    });
    const team = await prisma.team.create({ data: { name: tenantId }, select: { id: true } });
    await prisma.membership.create({
      data: { userId: user.id, teamId: team.id, accepted: true, role: "ADMIN" },
    });
    await prisma.apiKey.create({ data: { userId: user.id, teamId: team.id, hashedKey: sha256Hex(key) } });
    const api = { "x-api-key": `cal_${key}`, "x-tenant-id": `team-${team.id}` };
    expect((await route.GET(new Request(url, { headers: api }))).status).toBe(200);
    const jwt = await encode({ token: { id: user.id }, secret: sessionSecret });
    const cookie = `next-auth.session-token.1=${jwt.slice(42)}; next-auth.session-token.0=${jwt.slice(0, 42)}`;
    const submit = (origin: string) =>
      route.POST(
        new Request(url, {
          method: "POST",
          headers: { cookie, origin, "x-tenant-id": api["x-tenant-id"] },
          body: JSON.stringify({ name: "session", sample: 0 }),
        })
      );
    expect((await submit("https://other.invalid")).status).toBe(403);
    expect((await submit(new URL(url).origin)).status).toBe(201);
    await prisma.membership.update({
      where: { userId_teamId: { userId: user.id, teamId: team.id } },
      data: { accepted: false },
    });
    expect((await submit(new URL(url).origin)).status).toBe(403);
    expect((await route.GET(new Request(url, { headers: api }))).status).toBe(403);
  });
  it("round trips the web client over HTTP, including stale writes, SSE and deletion", async () => {
    const server = createServer(async (req, res) => {
      try {
        const method = req.method;
        if (method !== "GET" && method !== "POST" && method !== "PATCH" && method !== "DELETE")
          throw new Error("Unexpected method");
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        const request = new Request(new URL(req.url ?? "/", url), {
          method,
          headers: {
            authorization: req.headers.authorization ?? "",
            "idempotency-key": String(req.headers["idempotency-key"] ?? randomUUID()),
          },
          body: chunks.length ? Buffer.concat(chunks) : undefined,
        });
        const result = await route[method](request);
        res.writeHead(result.status, Object.fromEntries(result.headers));
        res.end(await result.text());
      } catch {
        res.writeHead(500).end();
      }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No listen address");
      const client = createBatch3CrudClient({ mode: "bearer", credential: token }, async (path, init) => {
        const endpoint = new URL(String(path), `http://127.0.0.1:${address.port}`);
        expect(endpoint.pathname).toBe(new URL(url).pathname);
        return fetch(endpoint, init);
      });
      const input = { name: "example", status: "ACTIVE", config: { sample: 0.75 } };
      const created = await client.create("f11", input);
      expect(created.config.sample).toBe(0.75);
      const saved = await client.update("f11", {
        ...input,
        name: "edited",
        id: created.id,
        expectedVersion: 1,
      });
      expect(saved.version).toBe(2);
      expect((await client.list("f11")).items.find((row) => row.id === created.id)?.name).toBe("edited");
      await expect(
        client.update("f11", { ...input, id: created.id, expectedVersion: 1 })
      ).rejects.toMatchObject({ status: 409 });
      const stream = await route.GET(new Request(url + "?stream=sse", { headers }));
      expect(await stream.text()).toContain(created.id);
      await expect(client.remove("f11", created.id, { expectedVersion: 1 })).rejects.toMatchObject({
        status: 409,
      });
      await client.remove("f11", created.id, { expectedVersion: 2 });
      expect((await route.GET(new Request(url + "?id=" + created.id, { headers }))).status).toBe(404);
    } finally {
      server.close();
    }
  });
});
