import { randomUUID } from "node:crypto";
import { prisma } from "@calcom/prisma";
import type { SelectedCalendar } from "@calcom/prisma/client";
import { afterAll, expect, it } from "vitest";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import { checkpointCalendar } from "../../packages/features/calendar-subscription/lib/sync/CalendarCheckpoint";

afterAll(async () => {
  await prisma.$disconnect();
});
it("advances one cursor and never overwrites a newer page or replaced calendar", async () => {
  if (!runtimeEnv.DATABASE_URL || runtimeEnv.DATABASE_URL !== runtimeEnv.ALCALEN_TEST_DATABASE_URL)
    throw Error("Disposable database required");
  const user = await prisma.user.create({ data: { email: `${randomUUID()}@example.invalid` } });
  const calendar = await prisma.selectedCalendar.create({
    data: { userId: user.id, integration: "google_calendar", externalId: randomUUID(), syncToken: "start" },
  });
  const read = (): Promise<SelectedCalendar> =>
    prisma.selectedCalendar.findUniqueOrThrow({ where: { id: calendar.id } });
  await checkpointCalendar(calendar, { ok: false });
  expect(await read()).toMatchObject({ syncToken: "start", syncErrorCount: 1 });
  const outcomes = await Promise.allSettled(
    ["A", "B"].map((syncToken) => checkpointCalendar(calendar, { ok: true, syncToken }))
  );
  expect(outcomes.filter((x) => x.status === "fulfilled")).toHaveLength(1);
  const winner = await read();
  expect(winner.syncToken).toBe(["A", "B"][outcomes.findIndex((x) => x.status === "fulfilled")]);
  expect(winner).toMatchObject({ syncErrorAt: null, syncErrorCount: 0 });
  await checkpointCalendar(calendar, { ok: false });
  expect(await read()).toEqual(winner);
  await expect(
    checkpointCalendar({ ...winner, externalId: randomUUID() }, { ok: true, syncToken: "bad" })
  ).rejects.toThrow("Calendar changed");
  await expect(
    checkpointCalendar({ ...winner, userId: user.id + 1 }, { ok: true, syncToken: "bad" })
  ).rejects.toThrow("Calendar changed");
  expect(await read()).toEqual(winner);
  await expect(
    checkpointCalendar({ ...winner, credentialId: 123 }, { ok: true, syncToken: "wrong-credential" })
  ).rejects.toThrow("Calendar changed");
  await checkpointCalendar(winner, { ok: true, syncToken: null });
  expect((await read()).syncToken).toBe(winner.syncToken);
});
