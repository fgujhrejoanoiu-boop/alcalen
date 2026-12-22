import type { PrismaClient } from "@calcom/prisma";
import type { CalendarCacheEvent } from "@calcom/prisma/client";
import type {
  CachedEventChange,
  CalendarRemoval,
  ICalendarCacheEventRepository,
} from "./CalendarCacheEventRepository.interface";

export class CalendarCacheEventRepository implements ICalendarCacheEventRepository {
  constructor(private prismaClient: PrismaClient) {}

  async findAllBySelectedCalendarIdsBetween(
    selectedCalendarId: string[],
    start: Date,
    end: Date
  ): Promise<Pick<CalendarCacheEvent, "start" | "end" | "timeZone">[]> {
    return this.prismaClient.calendarCacheEvent.findMany({
      where: {
        selectedCalendarId: {
          in: selectedCalendarId,
        },
        AND: [{ start: { lt: end } }, { end: { gt: start } }],
      },
      select: {
        start: true,
        end: true,
        timeZone: true,
      },
    });
  }

  async upsertMany(events: CachedEventChange[], removals: CalendarRemoval[] = []): Promise<void> {
    if (!events.length && !removals.length) return;
    if (removals.some((r) => !r.selectedCalendarId || !r.externalId))
      throw Error("Missing calendar or event ID");
    const rows = events.map((event) =>
      this.prismaClient.calendarCacheEvent.upsert({
        where: {
          selectedCalendarId_externalId: {
            externalId: event.externalId,
            selectedCalendarId: event.selectedCalendarId,
          },
        },
        update: {
          start: event.start,
          end: event.end,
          summary: event.summary,
          description: event.description,
          location: event.location,
          isAllDay: event.isAllDay,
          timeZone: event.timeZone,
          externalEtag: event.externalEtag,
          externalCreatedAt: event.externalCreatedAt,
          externalUpdatedAt: event.externalUpdatedAt,
          originalStartTime: event.originalStartTime,
          recurringEventId: event.recurringEventId,
        },
        create: event,
      })
    );
    if (!removals.length) {
      await this.prismaClient.$transaction(rows);
      return;
    }
    const deletions = [this.prismaClient.calendarCacheEvent.deleteMany({ where: { OR: removals } })];
    // Treat a provider page as one operation. Any failed insert must prevent cursor acknowledgement.
    await this.prismaClient.$transaction([...deletions, ...rows]);
  }

  async deleteMany(
    events: Pick<CalendarCacheEvent, "externalId" | "selectedCalendarId">[]
  ): Promise<{ count: number } | undefined> {
    // Only delete events with externalId and selectedCalendarId
    const conditions = events.filter((c) => c.externalId && c.selectedCalendarId);
    if (conditions.length === 0) {
      return;
    }

    return this.prismaClient.calendarCacheEvent.deleteMany({
      where: {
        OR: conditions,
      },
    });
  }

  async deleteAllBySelectedCalendarId(selectedCalendarId: string): Promise<{ count: number } | undefined> {
    if (!selectedCalendarId) {
      return;
    }

    return this.prismaClient.calendarCacheEvent.deleteMany({
      where: {
        selectedCalendarId,
      },
    });
  }

  async deleteStale(): Promise<{ count: number }> {
    return this.prismaClient.calendarCacheEvent.deleteMany({
      where: {
        end: { lte: new Date() },
      },
    });
  }
}
