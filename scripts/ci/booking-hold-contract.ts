import { randomBytes, randomUUID } from "node:crypto";
import { prisma } from "@calcom/prisma";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import { resetSingleFeatureRouteHandlersForTests } from "../../apps/api/v2/src/modules/alcalen/alcalen-single-feature-runtime";

function verifyHostLease(
  post: (r: Request) => Promise<Response>,
  makePayload: (ids: string[]) => Record<string, unknown>,
  count: number,
  remove: (r: Request) => Promise<Response>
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
  const setup = () => setupLease(post, makePayload, count, remove, secret);
  verifyLeaseRaces(setup, count);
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

  it("denies stale release, releases all hosts on deletion and can rebook", async () => {
    const { booking, submit, slots, release } = await setup();
    const first = await booking();
    const key = randomUUID();
    const { data } = await (await submit(first.uid, key)).json();
    expect((await release(data.id, 2)).status).toBe(409);
    expect(await slots()).toHaveLength(count);
    expect((await release(data.id, 1)).status).toBe(200);
    expect(await slots()).toHaveLength(0);
    expect((await submit(first.uid, key)).status).toBe(409);
    expect((await submit(first.uid, randomUUID())).status).toBe(201);
  });
  it("refuses a replay after the booking is cancelled", async () => {
    const { booking, submit, tenantId } = await setup();
    const { uid } = await booking();
    const key = randomUUID();
    expect((await submit(uid, key)).status).toBe(201);
    await prisma.booking.update({ where: { uid }, data: { status: "CANCELLED" } });
    expect((await submit(uid, key)).status).toBe(409);
    expect(await prisma.alcalenUsageLedger.count({ where: { tenantId } })).toBe(1);
  });
  it("detects a missing lease and never removes the replacement on late cancellation", async () => {
    const { booking, submit, slots, release } = await setup();
    const { uid } = await booking();
    const key = randomUUID();
    const { data } = await (await submit(uid, key)).json();
    const ids = (await slots()).map((row) => row.id);
    await prisma.selectedSlots.deleteMany({ where: { id: { in: ids } } });
    expect((await submit(uid, key)).status).toBe(409);
    expect((await submit(uid, randomUUID())).status).toBe(201);
    expect((await release(data.id, 1)).status).toBe(200);
    expect(await slots()).toHaveLength(count);
  });
  it("checks current admin rights on a replay and on cancellation", async () => {
    const { admin, team, booking, submit, release, slots } = await setup();
    const { uid } = await booking();
    const key = randomUUID();
    const { data } = await (await submit(uid, key)).json();
    await prisma.membership.update({
      where: { userId_teamId: { teamId: team.id, userId: admin.id } },
      data: { role: "MEMBER" },
    });
    expect((await submit(uid, key)).status).toBe(403);
    expect((await release(data.id, 1)).status).toBe(403);
    expect(await slots()).toHaveLength(count);
  });
}

function verifyLeaseRaces(setup: () => ReturnType<typeof setupLease>, count: number) {
  it("serializes fifty simultaneous attempts without partial leases or duplicate billing", async ({
    annotate,
  }) => {
    const { booking, submit, slots, tenantId } = await setup();
    const inputs = await Promise.all(Array.from({ length: 50 }, () => booking()));
    const attempts = await Promise.all(
      inputs.map(async (item) => {
        const start = performance.now();
        const response = await submit(item.uid, randomUUID());
        return { code: response.status, elapsed: performance.now() - start };
      })
    );
    expect(attempts.filter((r) => r.code === 201)).toHaveLength(1);
    expect(attempts.map((r) => r.code).sort()).toEqual([201, ...Array.from({ length: 49 }, () => 409)]);
    expect(await slots()).toHaveLength(count);
    expect(await prisma.alcalenUsageLedger.count({ where: { tenantId } })).toBe(1);
    expect(await prisma.alcalenCreateReceipt.count({ where: { tenantId } })).toBe(1);
    const ordered = attempts.map((v) => v.elapsed).sort((a, b) => a - b);
    await annotate("50 attempts, local p95 " + ordered[47].toFixed(1) + " ms including contention");
  }, 20000);
  it("denies a replay when a host is no longer a team member but permits release", async () => {
    const { booking, submit, ids, team, slots, release } = await setup();
    const { uid } = await booking();
    const key = randomUUID();
    const first = await submit(uid, key);
    expect(first.status).toBe(201);
    const record = (await first.json()).data;
    await prisma.membership.update({
      where: { userId_teamId: { teamId: team.id, userId: ids[0] } },
      data: { accepted: false },
    });
    expect((await submit(uid, key)).status).toBe(403);
    expect((await release(record.id, record.version)).status).toBe(200);
    expect(await slots()).toHaveLength(0);
  });
  it("rechecks intervening absences and confirmed bookings before replay", async () => {
    const { booking, submit, ids, startTime, endTime, tenantId } = await setup();
    const { uid } = await booking();
    const key = randomUUID();
    expect((await submit(uid, key)).status).toBe(201);
    const absence = await prisma.outOfOfficeEntry.create({
      data: { uuid: randomUUID(), userId: ids[0], start: startTime, end: endTime },
    });
    expect((await submit(uid, key)).status).toBe(409);
    await prisma.outOfOfficeEntry.delete({ where: { id: absence.id } });
    expect((await submit(uid, key)).status).toBe(200);
    await prisma.booking.create({
      data: {
        uid: randomUUID(),
        title: "Intervening booking",
        startTime,
        endTime,
        status: "ACCEPTED",
        userId: ids[0],
      },
    });
    expect((await submit(uid, key)).status).toBe(409);
    expect(await prisma.alcalenUsageLedger.count({ where: { tenantId } })).toBe(1);
  });
}
async function setupLease(
  post: (r: Request) => Promise<Response>,
  makePayload: (ids: string[]) => Record<string, unknown>,
  count: number,
  remove: (r: Request) => Promise<Response>,
  secret: string
) {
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
  const release = (id: string, version: number) =>
    remove(
      new Request("https://calendar.example.invalid/?id=" + id + "&expectedVersion=" + version, {
        method: "DELETE",
        headers: { authorization },
      })
    );
  return { ids, admin, team, startTime, endTime, tenantId, booking, submit, slots, release };
}

export { verifyHostLease };
