import { randomBytes, randomUUID } from "node:crypto";
import { prisma } from "@calcom/prisma";
import { afterAll, expect, vi } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";

afterAll(async () => {
  vi.unstubAllEnvs();
  await prisma.$disconnect();
});
async function scope(endpoint: string, post: (req: Request) => Promise<Response>) {
  if (!runtimeEnv.DATABASE_URL || runtimeEnv.DATABASE_URL !== runtimeEnv.ALCALEN_TEST_DATABASE_URL)
    throw Error("Disposable database required");
  const secret = randomBytes(32).toString("hex");
  vi.stubEnv("ALCALEN_SIGNING_SECRET", secret);
  const { id: userId } = await prisma.user.create({ data: { email: `${randomUUID()}@example.invalid` } });
  const createEvent = async () => {
    const { id: teamId } = await prisma.team.create({ data: { name: randomUUID() } });
    const { id } = await prisma.eventType.create({
      data: { teamId, slug: randomUUID(), title: "Consultation", length: 30 },
    });
    return { teamId, id };
  };
  const [event, other] = await Promise.all([createEvent(), createEvent()]);
  const member = await prisma.membership.create({
    data: { teamId: event.teamId, userId, role: "ADMIN", accepted: true },
  });
  const tenantId = "team-" + event.teamId;
  const authorization =
    "Bearer " + issueAlcalenBearerToken({ tenantId, sub: "user-" + userId, roles: ["admin"] }, secret);
  const send = (input: unknown, extra: Record<string, string> = {}) =>
    post(
      new Request("https://calendar.example.invalid/api/v2/alcalen/" + endpoint, {
        method: "POST",
        headers: { authorization, "content-type": "application/json", "x-tenant-id": tenantId, ...extra },
        body: JSON.stringify(input),
      })
    );
  let base = Date.now() - 7200000;
  const booking = (id = event.id) => {
    base -= 3600000;
    return prisma.booking.create({
      data: {
        uid: randomUUID(),
        eventTypeId: id,
        userId,
        title: "Follow up with clinic",
        description: "private note",
        startTime: new Date(base),
        endTime: new Date(base + 1800000),
        status: "ACCEPTED",
      },
    });
  };
  async function verify(input: Record<string, unknown>) {
    expect((await send(input, { authorization: "" })).status).toBe(401);
    expect((await send(input, { "x-tenant-id": "team-" + other.teamId })).status).toBe(403);
    expect((await send({ ...input, tenantId: "other" })).status).toBe(400);
    expect((await send({ data: "x".repeat(4097) })).status).toBe(400);
    expect((await send(input, { "content-type": "text/plain" })).status).toBe(415);
    await prisma.membership.update({ where: { id: member.id }, data: { accepted: false } });
    expect((await send(input)).status).toBe(403);
  }
  return { send, verify, booking, tenantId, other, event };
}
export { scope };
