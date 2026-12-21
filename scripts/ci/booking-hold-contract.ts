import { randomBytes, randomUUID } from "node:crypto";
import { prisma } from "@calcom/prisma";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import { resetSingleFeatureRouteHandlersForTests } from "../../apps/api/v2/src/modules/alcalen/alcalen-single-feature-runtime";

function verifyHostLease(
  post: (r: Request) => Promise<Response>,
  makePayload: (ids: string[]) => Record<string, unknown>,
  count: number
) {
  const secret = randomBytes(32).toString("hex");
  beforeAll(() => {
    if (!runtimeEnv.DATABASE_URL || runtimeEnv.DATABASE_URL !== runtimeEnv.ALCALEN_TEST_DATABASE_URL)
      throw Error("Disposable DB required");
    vi.stubEnv("ALCALEN_SIGNING_SECRET", secret);
    resetSingleFeatureRouteHandlersForTests();
  });
  afterAll(async () => {
    resetSingleFeatureRouteHandlersForTests();
    vi.unstubAllEnvs();
    await prisma.$disconnect();
  });
  async function setup() {
    const user = () =>
      prisma.user.create({ data: { email: randomUUID() + "@example.invalid" }, select: { id: true } });
    const admin = await user();
    const team = await prisma.team.create({
      data: { name: "Host lease " + randomUUID() },
      select: { id: true },
    });
    const event = await prisma.eventType.create({
      data: {
        teamId: team.id,
        title: "Routing",
        slug: randomUUID(),
        length: 30,
        schedulingType: "ROUND_ROBIN",
      },
      select: { id: true },
    });
    const ids: number[] = [];
    for (let index = 0; index < count; index++) {
      const host = await user();
      ids.push(host.id);
      await prisma.host.create({ data: { eventTypeId: event.id, userId: host.id, weight: 50 } });
    }
    await prisma.membership.createMany({
      data: [
        { teamId: team.id, userId: admin.id, accepted: true, role: "ADMIN" },
        ...ids.map((userId) => ({ teamId: team.id, userId, accepted: true, role: "MEMBER" as const })),
      ],
    });
    const startTime = new Date(Date.now() + 3_600_000);
    const endTime = new Date(startTime.getTime() + 1_800_000);
    const booking = async () =>
      prisma.booking.create({
        data: {
          uid: randomUUID(),
          title: "Available",
          startTime,
          endTime,
          status: "AWAITING_HOST",
          eventTypeId: event.id,
        },
        select: { uid: true },
      });
    const tenantId = "team-" + team.id;
    const authorization =
      "Bearer " + issueAlcalenBearerToken({ sub: "user-" + admin.id, tenantId, roles: ["admin"] }, secret);
    const submit = (bookingUid: string, key: string, hostIds = ids) =>
      post(
        new Request("https://calendar.example.invalid/", {
          method: "POST",
          headers: { authorization, "idempotency-key": key, "content-type": "application/json" },
          body: JSON.stringify({ bookingUid, ...makePayload(hostIds.map(String)) }),
        })
      );
    const slots = () => prisma.selectedSlots.findMany({ where: { eventTypeId: event.id } });
    return { ids, admin, team, startTime, endTime, tenantId, booking, submit, slots };
  }
  it("reserves one complete set across competing bookings and replays the winner once", async () => {
    const { booking, submit, slots, tenantId } = await setup();
    const input = await Promise.all([booking(), booking()]);
    const keys = [randomUUID(), randomUUID()];
    const results = await Promise.all(input.map((b, i) => submit(b.uid, keys[i])));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const i = results.findIndex((r) => r.status === 201);
    expect((await submit(input[i].uid, keys[i])).status).toBe(200);
    const held = await slots();
    expect(held).toHaveLength(count);
    expect(held.every((h) => h.releaseAt.getTime() > Date.now())).toBe(true);
    expect(await prisma.alcalenUsageLedger.count({ where: { tenantId } })).toBe(1);
    expect(await prisma.alcalenCreateReceipt.count({ where: { tenantId } })).toBe(1);
  });
  it("refuses foreign hosts, leave, and revoked administration without persisting a partial claim", async () => {
    const { ids, admin, team, startTime, endTime, tenantId, booking, submit, slots } = await setup();
    const { uid } = await booking();
    const key = randomUUID();
    expect((await submit(uid, key, [admin.id, ...ids.slice(1)])).status).toBe(403);
    await prisma.outOfOfficeEntry.create({
      data: { uuid: randomUUID(), userId: ids[0], start: startTime, end: endTime },
    });
    expect((await submit(uid, key)).status).toBe(409);
    await prisma.membership.update({
      where: { userId_teamId: { teamId: team.id, userId: admin.id } },
      data: { accepted: false },
    });
    expect((await submit(uid, key)).status).toBe(403);
    expect(await slots()).toHaveLength(0);
    expect(await prisma.alcalenCreateReceipt.count({ where: { tenantId } })).toBe(0);
    expect(await prisma.alcalenUsageLedger.count({ where: { tenantId } })).toBe(0);
  });
}
export { verifyHostLease };
