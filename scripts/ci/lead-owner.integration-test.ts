import { randomBytes, randomUUID } from "node:crypto";
import { prisma } from "@calcom/prisma";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import { resetSingleFeatureRouteHandlersForTests } from "../../apps/api/v2/src/modules/alcalen/alcalen-single-feature-runtime";
import * as primary from "../../apps/web/app/api/v2/alcalen/crm-synced/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/crm-synced-instant-lead-qualification/route";

const secret = randomBytes(32).toString("hex");
beforeAll(async () => {
  if (!runtimeEnv.DATABASE_URL || runtimeEnv.DATABASE_URL !== runtimeEnv.ALCALEN_TEST_DATABASE_URL)
    throw Error("Disposable DB required");
  resetSingleFeatureRouteHandlersForTests();
  vi.stubEnv("ALCALEN_SIGNING_SECRET", secret);
  await prisma.app.upsert({
    where: { slug: "hubspot" },
    create: { slug: "hubspot", dirName: "hubspot", categories: ["crm"] },
    update: {},
  });
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  resetSingleFeatureRouteHandlersForTests();
  vi.unstubAllEnvs();
  await prisma.$disconnect();
});
async function fixture() {
  const team = await prisma.team.create({ data: { name: randomUUID() } });
  const user = () => prisma.user.create({ data: { email: randomUUID() + "@example.invalid" } });
  const [admin, owner, other] = await Promise.all([user(), user(), user()]);
  await prisma.membership.createMany({
    data: [admin, owner, other].map((user) => ({
      userId: user.id,
      teamId: team.id,
      accepted: true,
      role: user === admin ? ("ADMIN" as const) : ("MEMBER" as const),
    })),
  });
  const type = await prisma.eventType.create({
    data: { teamId: team.id, title: "Qualification", slug: randomUUID(), length: 30 },
  });
  const email = randomUUID() + "@example.invalid";
  const booking = await prisma.booking.create({
    data: {
      eventTypeId: type.id,
      uid: randomUUID(),
      status: "PENDING",
      title: "Contact",
      startTime: new Date(Date.now() + 3600000),
      endTime: new Date(Date.now() + 5400000),
      attendees: { create: { name: "Contact", email, timeZone: "UTC" } },
    },
  });
  const token = randomUUID();
  const credential = await prisma.credential.create({
    data: {
      teamId: team.id,
      appId: "hubspot",
      type: "hubspot_crm",
      invalid: false,
      key: { accessToken: token, expiryDate: Date.now() + 60000 },
    },
  });
  let active = owner;
  const provider = vi.fn<typeof fetch>(async (url, init) => {
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer " + token);
    if (String(url) === "https://api.hubapi.com/crm/v3/objects/contacts/search") {
      return Response.json({
        total: 1,
        results: [{ id: "contact", properties: { email, hubspot_owner_id: String(active.id) } }],
      });
    }
    expect(String(url)).toBe("https://api.hubapi.com/crm/v3/owners/" + active.id);
    return Response.json({ id: String(active.id), archived: false, email: active.email });
  });
  vi.stubGlobal("fetch", provider);
  const tenantId = "team-" + team.id;
  const headers = {
    authorization:
      "Bearer " + issueAlcalenBearerToken({ tenantId, sub: "user-" + admin.id, roles: ["admin"] }, secret),
    "content-type": "application/json",
    "idempotency-key": randomUUID(),
  };
  const url = "https://calendar.example.invalid/api/v2/alcalen/crm-synced";
  const request = (method: string, body: unknown) =>
    new Request(url, { method, headers, body: JSON.stringify(body) });
  const submit = () =>
    primary.POST(
      request("POST", {
        leadEmail: email,
        bookingUid: booking.uid,
        gdprConsentGranted: true,
        consentVersion: "2026.1",
        companyDomain: "example.invalid",
        crmProvider: "hubspot",
        annualContractValueUsd: 18000,
      })
    );
  const revoke = (id: string) =>
    alias.PATCH(request("PATCH", { id, expectedVersion: 1, gdprConsentGranted: false }));
  return {
    submit,
    revoke,
    owner,
    booking,
    team,
    token,
    email,
    tenantId,
    provider,
    credential,
    reassign: () => {
      active = other;
    },
  };
}
it("refuses changed assignment on replay and removes CRM linkage after consent withdrawal", async () => {
  const { submit, revoke, owner, token, email, tenantId, provider, reassign } = await fixture();
  const response = await submit();
  expect(response.status).toBe(201);
  const record = (await response.json()).data;
  expect(JSON.parse(record.payloadJson)).toMatchObject({
    ownerUserId: owner.id,
    decision: "qualified",
    gdprConsentGranted: true,
  });
  expect(record.payloadJson).not.toContain(token);
  expect(record.payloadJson).not.toContain(email);
  expect((await submit()).status).toBe(200);
  reassign();
  expect((await submit()).status).toBe(409);
  expect(await prisma.alcalenUsageLedger.count({ where: { tenantId } })).toBe(1);
  const retired = await revoke(record.id);
  expect(retired.status).toBe(200);
  expect(JSON.parse((await retired.json()).data.payloadJson)).toMatchObject({
    companyDomain: null,
    annualContractValueUsd: null,
    ownerUserId: null,
    qualifiedByActorId: null,
    leadHash: null,
  });
  provider.mockClear();
  expect((await submit()).status).toBe(403);
  expect(provider).not.toHaveBeenCalled();
});
it("declines an expired grant, retries without another receipt and checks current membership", async () => {
  const { submit, credential, token, owner, provider, team, tenantId } = await fixture();
  const setExpiry = (expiryDate: number) =>
    prisma.credential.update({
      where: { id: credential.id },
      data: { key: { accessToken: token, expiryDate } },
    });
  await setExpiry(Date.now() - 1);
  expect((await submit()).status).toBe(503);
  expect(provider).not.toHaveBeenCalled();
  expect(await prisma.alcalenCreateReceipt.count({ where: { tenantId } })).toBe(0);
  await setExpiry(Date.now() + 60000);
  expect((await submit()).status).toBe(201);
  await prisma.membership.update({
    where: { userId_teamId: { teamId: team.id, userId: owner.id } },
    data: { accepted: false },
  });
  expect((await submit()).status).toBe(409);
  expect(await prisma.alcalenCreateReceipt.count({ where: { tenantId } })).toBe(1);
});
