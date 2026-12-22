import { randomUUID } from "node:crypto";
import { prisma } from "@calcom/prisma";
import type { CalendarCacheEvent } from "@calcom/prisma/client";
import { afterAll, expect, it } from "vitest";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import { CalendarCacheEventRepository } from "../../packages/features/calendar-subscription/lib/cache/CalendarCacheEventRepository";

afterAll(async () => {
  await prisma.$disconnect();
});
it("rolls back the whole cache page on a foreign-key failure and applies a retry exactly once", async () => {
  if (!runtimeEnv.DATABASE_URL || runtimeEnv.DATABASE_URL !== runtimeEnv.ALCALEN_TEST_DATABASE_URL)
    throw Error("Disposable database required");
  const user = await prisma.user.create({ data: { email: `${randomUUID()}@example.invalid` } });
  const id = async (): Promise<string> =>
    (
      await prisma.selectedCalendar.create({
        data: { userId: user.id, integration: "google_calendar", externalId: randomUUID() },
      })
    ).id;
  const first = await id(),
    second = await id();
  const repository = new CalendarCacheEventRepository(prisma);
  const event = {
    selectedCalendarId: first,
    externalId: "old",
    externalEtag: "etag-1",
    start: new Date("2031-10-15T11:00:00Z"),
    end: new Date("2031-10-15T11:30:00Z"),
  };
  const next = { ...event, externalId: "next" };
  const removed = [{ selectedCalendarId: first, externalId: event.externalId }];
  const rows = (selectedCalendarId: string): Promise<CalendarCacheEvent[]> =>
    prisma.calendarCacheEvent.findMany({ where: { selectedCalendarId } });
  await repository.upsertMany([event, { ...event, selectedCalendarId: second }]);
  await expect(
    repository.upsertMany([next, { ...event, selectedCalendarId: randomUUID() }], removed)
  ).rejects.toMatchObject({ code: "P2003" });
  expect(await rows(first)).toMatchObject([event]);
  await repository.upsertMany([next], removed);
  await repository.upsertMany([{ ...next, externalEtag: "etag-2" }], removed);
  expect(await rows(first)).toMatchObject([{ ...next, externalEtag: "etag-2" }]);
  expect(await rows(second)).toMatchObject([event].map((item) => ({ ...item, selectedCalendarId: second })));
});
