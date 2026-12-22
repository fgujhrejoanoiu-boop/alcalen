import { randomBytes, randomUUID } from "node:crypto";
import { prisma } from "@calcom/prisma";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { runtimeEnv } from "../../../api/v2/src/modules/alcalen/alcalen-env";
import { bookingTeam } from "./booking-team";

beforeAll(() => {
  if (!runtimeEnv.DATABASE_URL || runtimeEnv.DATABASE_URL !== runtimeEnv.ALCALEN_TEST_DATABASE_URL)
    throw Error("Select a disposable test database");
  vi.stubEnv("ALCALEN_SIGNING_SECRET", randomBytes(32).toString("hex"));
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await prisma.$disconnect();
});
it("requires a session and rejects ambiguous team identifiers", async () => {
  expect((await bookingTeam(null, "5")).state).toBe("login");
  for (const value of ["05", "5x", "-4", "2147483648", "1.0", "0"])
    expect((await bookingTeam("alcalen.session-token=invalid", value)).state).toBe("denied");
});
it("lists only eligible teams and denies stale, locked and expired sessions", async () => {
  const user = await prisma.user.create({ data: { email: randomUUID() + "@example.invalid" } });
  const session = await prisma.session.create({
    data: { userId: user.id, sessionToken: randomUUID(), expires: new Date(Date.now() + 60000) },
  });
  const cookie = "alcalen.session-token=" + session.sessionToken;
  const team = () => prisma.team.create({ data: { name: randomUUID() }, select: { id: true, name: true } });
  const first = await team(),
    second = await team(),
    memberOnly = await team(),
    pending = await team();
  await prisma.membership.createMany({
    data: [
      { userId: user.id, teamId: first.id, role: "ADMIN", accepted: true },
      { userId: user.id, teamId: second.id, role: "OWNER", accepted: true },
      { userId: user.id, teamId: memberOnly.id, role: "MEMBER", accepted: true },
      { userId: user.id, teamId: pending.id, role: "ADMIN", accepted: false },
    ],
  });
  const load = (id: number) => bookingTeam(cookie, String(id));
  expect(await load(first.id)).toEqual({ state: "granted", teamId: first.id, teams: [first, second] });
  expect((await load(memberOnly.id)).state).toBe("denied");
  expect((await load(pending.id)).state).toBe("denied");
  await prisma.membership.update({
    where: { userId_teamId: { userId: user.id, teamId: first.id } },
    data: { accepted: false },
  });
  expect((await load(first.id)).state).toBe("denied");
  await prisma.user.update({ where: { id: user.id }, data: { locked: true } });
  expect((await load(second.id)).state).toBe("login");
  await prisma.user.update({ where: { id: user.id }, data: { locked: false } });
  await prisma.session.update({ where: { id: session.id }, data: { expires: new Date(0) } });
  expect((await load(second.id)).state).toBe("login");
});
