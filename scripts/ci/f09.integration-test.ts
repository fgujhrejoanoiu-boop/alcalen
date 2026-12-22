import { randomBytes, randomUUID } from "node:crypto";
import { prisma } from "@calcom/prisma";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import {
  registerGlobalAlcalenPrismaClient,
  resetGlobalAlcalenPrismaClientForTests,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-bootstrap";
import * as primary from "../../apps/web/app/api/v2/alcalen/r22-authzed-rebac-tenant-isolation/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/rebac/route";

const secret = randomBytes(32).toString("hex");
const url = "https://calendar.example.invalid/api/v2/alcalen/";
async function setup() {
  const user = () => prisma.user.create({ data: { email: randomUUID() + "@example.invalid" } });
  const admin = await user(),
    subject = await user();
  const team = await prisma.team.create({ data: { name: randomUUID() } });
  const member = await prisma.membership.create({
    data: { teamId: team.id, userId: admin.id, accepted: true, role: "ADMIN" },
  });
  await prisma.membership.create({
    data: { teamId: team.id, userId: subject.id, accepted: true, role: "MEMBER" },
  });
  const tenantId = "team-" + team.id;
  const authorization =
    "Bearer " + issueAlcalenBearerToken({ sub: "user-" + admin.id, tenantId, roles: ["admin"] }, secret);
  const input = {
    subjectId: "usr-" + subject.id,
    subjectType: "user",
    objectId: tenantId,
    objectType: "team",
    relation: "viewer",
  };
  function call(
    route: typeof primary,
    method: "POST" | "GET" | "DELETE" | "PATCH",
    data?: unknown,
    key: string = randomUUID(),
    query = ""
  ) {
    return route[method](
      new Request(url + (route === primary ? "r22-authzed-rebac-tenant-isolation" : "rebac") + query, {
        method,
        headers: { authorization, "idempotency-key": key, "content-type": "application/json" },
        body: JSON.stringify(data),
      })
    );
  }
  return { input, member, tenantId, call, subject, team };
}
beforeAll(() => {
  if (!runtimeEnv.DATABASE_URL || runtimeEnv.DATABASE_URL !== runtimeEnv.ALCALEN_TEST_DATABASE_URL)
    throw Error("Disposable database required");
  vi.stubEnv("ALCALEN_SIGNING_SECRET", secret);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await prisma.$disconnect();
});
it("denies unsigned, cross-team, overprivileged, and stale writes without a receipt", async () => {
  const { input, tenantId, call } = await setup();
  expect((await primary.GET(new Request(url))).status).toBe(401);
  expect((await call(primary, "POST", { ...input, objectId: "team-99999999" })).status).toBe(403);
  expect((await call(alias, "POST", { ...input, relation: "owner" })).status).toBe(403);
  expect((await call(primary, "POST", { ...input, consistencyToken: "stale" })).status).toBe(409);
  expect(await prisma.alcalenCreateReceipt.count({ where: { tenantId } })).toBe(0);
});
it("serializes grants across routes and rejects stale versions", async () => {
  const { call, input, tenantId } = await setup();
  const key = randomUUID();
  const responses = await Promise.all([call(primary, "POST", input, key), call(alias, "POST", input, key)]);
  expect(responses.map((r) => r.status).sort()).toEqual([200, 201]);
  const { id, version } = (await responses[0].json()).data;
  const update = { id, status: "REVOKED", expectedVersion: version };
  const writes = await Promise.all([call(alias, "PATCH", update), call(primary, "PATCH", update)]);
  expect(writes.map((x) => x.status).sort()).toEqual([200, 409]);
  expect((await call(primary, "DELETE", undefined, key, "?id=" + id + "&expectedVersion=1")).status).toBe(
    409
  );
  expect((await call(alias, "DELETE", undefined, key, "?id=" + id + "&expectedVersion=2")).status).toBe(200);
  expect(await prisma.alcalenUsageLedger.count({ where: { tenantId } })).toBe(3);
});
it("rechecks membership even with an unexpired signed token and existing receipt", async () => {
  const { input, call, member } = await setup();
  const key = randomUUID();
  expect((await call(alias, "POST", input, key)).status).toBe(201);
  await prisma.membership.update({ where: { id: member.id }, data: { accepted: false } });
  expect((await call(primary, "GET")).status).toBe(403);
  expect((await call(alias, "POST", input, key)).status).toBe(403);
});

it("checks the target membership and role on an identical retry", async () => {
  const { input, call, subject, team, tenantId } = await setup();
  const key = randomUUID();
  expect((await call(primary, "POST", input, key)).status).toBe(201);
  const where = { userId_teamId: { userId: subject.id, teamId: team.id } };
  await prisma.membership.update({ where, data: { role: "ADMIN" } });
  expect((await call(alias, "POST", input, key)).status).toBe(409);
  await prisma.membership.update({ where, data: { accepted: false } });
  expect((await call(primary, "POST", input, key)).status).toBe(403);
  expect(await prisma.alcalenUsageLedger.count({ where: { tenantId } })).toBe(1);
});
it("invalidates grant proofs on revocation, including duplicate POSTs", async () => {
  const { input, call, tenantId } = await setup();
  const key = randomUUID();
  const { id } = (await (await call(primary, "POST", input, key)).json()).data;
  const revoke = (expectedVersion: number) =>
    call(alias, "PATCH", { id, expectedVersion, status: "REVOKED" });
  const revoked = await revoke(1);
  expect(revoked.status).toBe(200);
  const row = (await (await call(primary, "GET", undefined, key, "?id=" + id)).json()).data;
  expect(JSON.parse(row.payloadJson)).toMatchObject({
    grantedRelations: [],
    consistencyToken: null,
    zedTokenProof: null,
  });
  expect((await revoke(2)).status).toBe(409);
  expect((await call(alias, "POST", input, key)).status).toBe(409);
  expect(await prisma.alcalenUsageLedger.count({ where: { tenantId } })).toBe(2);
});

async function withMeteringFailure(operation: () => Promise<Response>) {
  let writes = 0;
  const client = prisma.$extends({
    query: {
      alcalenUsageLedger: {
        async create({ args, query }) {
          await query(args);
          writes++;
          throw new Error("Injected failure after usage insert");
        },
      },
    },
  });
  // Prisma extensions omit client-management methods. All SQL still runs on the real transaction.
  registerGlobalAlcalenPrismaClient(client as unknown as typeof prisma);
  try {
    const res = await operation();
    expect(writes).toBe(1);
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("Injected failure");
  } finally {
    resetGlobalAlcalenPrismaClientForTests();
  }
}

it("keeps signatures and receipts consistent if charging fails during a grant, revocation or deletion", async () => {
  const { input, call, member, tenantId } = await setup();
  const key = randomUUID();
  const data = { ...input, subjectId: "me" };
  const usage = () => prisma.alcalenUsageLedger.count({ where: { tenantId } });
  const receipts = () => prisma.alcalenCreateReceipt.count({ where: { tenantId } });
  await withMeteringFailure(() => call(primary, "POST", data, key));
  expect(await receipts()).toBe(0);
  expect(await usage()).toBe(0);
  expect((await (await call(alias, "GET")).json()).data).toEqual([]);
  const response = await call(alias, "POST", data, key);
  expect(response.status).toBe(201);
  const record = (await response.json()).data;
  expect(JSON.parse(record.payloadJson).tupleString).toBe(
    tenantId + ":team:" + tenantId + "#viewer@user:user-" + member.userId
  );
  const query = "?id=" + record.id;
  const read = async () => (await (await call(primary, "GET", undefined, key, query)).json()).data;
  await withMeteringFailure(() =>
    call(primary, "PATCH", { id: record.id, expectedVersion: 1, status: "REVOKED" })
  );
  expect(await read()).toEqual(record);
  await withMeteringFailure(() => call(alias, "DELETE", undefined, key, query + "&expectedVersion=1"));
  expect(await read()).toEqual(record);
  expect(await usage()).toBe(1);
  expect(await receipts()).toBe(1);
});
