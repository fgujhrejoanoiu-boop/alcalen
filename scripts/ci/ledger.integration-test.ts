import { randomBytes, randomUUID } from "node:crypto";
import { prisma } from "@calcom/prisma";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import { POST } from "../../apps/web/app/api/v2/alcalen/billing-metering/route";
import { measureLedger, utcWindow } from "../../billing/metering/ledger";

beforeAll(() => {
  if (!runtimeEnv.DATABASE_URL || runtimeEnv.DATABASE_URL !== runtimeEnv.ALCALEN_TEST_DATABASE_URL)
    throw Error("Disposable database required");
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await prisma.$disconnect();
});
it("uses UTC boundaries and rejects invalid calendar months", () => {
  expect(utcWindow("2024-12").lt.toISOString()).toBe("2025-01-01T00:00:00.000Z");
  expect(() => utcWindow("2025-13")).toThrow();
});
it("counts unsampled tenant usage with the subscribed plan and blocks mid-cycle cancellation", async () => {
  const team = await prisma.team.create({ data: { name: randomUUID() } });
  const user = await prisma.user.create({ data: { email: randomUUID() + "@example.invalid" } });
  await prisma.membership.create({
    data: { teamId: team.id, userId: user.id, role: "OWNER", accepted: true },
  });
  const sub = await prisma.teamBilling.create({
    data: {
      teamId: team.id,
      status: "active",
      planName: "Standard",
      customerId: randomUUID(),
      subscriptionId: randomUUID(),
      subscriptionItemId: randomUUID(),
    },
  });
  const actor = {
    tenantId: "team-" + team.id,
    actorId: "user-" + user.id,
    roles: ["admin"],
    tokenType: "bearer",
    issuedAt: 0,
    expiresAt: 1,
  } as const;
  vi.stubEnv(
    "ALCALEN_METER_POLICY",
    JSON.stringify({
      Standard: {
        routes: { tier: "TEAM", featureId: "R18-F01", includedUnits: 2, overageUnitPriceCents: 5 },
      },
    })
  );
  const window = new Date().toISOString().slice(0, 7);
  for (const tenantId of [actor.tenantId, "foreign-" + team.id]) {
    await prisma.alcalenUsageLedger.create({
      data: {
        tenantId,
        featureId: "R18-F01",
        operation: "CREATE",
        unitsConsumed: 3,
        latencyMs: 1,
        checksum: randomUUID(),
      },
    });
  }
  const read = () => prisma.$transaction((tx) => measureLedger(tx, actor, window, "routes"));
  expect(await read()).toMatchObject({ consumedUnits: 3, includedUnits: 2, planTier: "TEAM" });
  const secret = randomBytes(32).toString("hex");
  vi.stubEnv("ALCALEN_SIGNING_SECRET", secret);
  const token = issueAlcalenBearerToken(
    { tenantId: actor.tenantId, sub: actor.actorId, roles: ["admin"] },
    secret
  );
  const key = randomUUID();
  const replay = (includeAssumptions = true) =>
    POST(
      new Request("https://calendar.example.invalid/api/v2/alcalen/billing-metering", {
        method: "POST",
        headers: {
          authorization: "Bearer " + token,
          "content-type": "application/json",
          "idempotency-key": key,
        },
        body: JSON.stringify({
          source: "ledger",
          billingWindow: window,
          meterName: "routes",
          ...(includeAssumptions ? { planTier: "FREE", consumedUnits: 0, includedUnits: 100 } : {}),
        }),
      })
    );
  const original = await replay();
  expect(original.status).toBe(201);
  expect(JSON.parse((await original.json()).data.payloadJson)).toMatchObject({
    source: "ledger",
    planTier: "TEAM",
    consumedUnits: 3,
    includedUnits: 2,
    overageCents: 5,
  });
  expect((await replay(false)).status).toBe(200);
  await prisma.teamBilling.update({ where: { id: sub.id }, data: { status: "canceled" } });
  await expect(read()).rejects.toMatchObject({ status: 403 });
  expect((await replay()).status).toBe(403);
});
