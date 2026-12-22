import type { PrismaTransaction } from "@calcom/prisma";
import type { AuthenticatedActor } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { AlcalenDomainInvariantError } from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";
import { lockTeamBooking } from "../booking-holds/lease";
import type { AiReschedulerCreateInput } from "./ai_rescheduler_prisma_repository";

function unavailable(): never {
  throw new AlcalenDomainInvariantError(
    409,
    "RESCHEDULE_UNAVAILABLE",
    "Refresh the booking and candidate times"
  );
}
async function availableCandidates(
  tx: PrismaTransaction,
  actor: AuthenticatedActor,
  input: AiReschedulerCreateInput
) {
  const booking = await lockTeamBooking(tx, actor, input.bookingUid);
  const { userId, teamId, startTime, endTime } = booking;
  if (
    !userId ||
    booking.status.toLowerCase() !== "accepted" ||
    startTime <= new Date() ||
    endTime <= startTime
  )
    unavailable();
  const hosts = await tx.$queryRaw<{ id: number }[]>`
 SELECT u.id FROM users u JOIN "Membership" m ON u.id=m."userId"
 JOIN "Host" h ON h."userId"=u.id AND h."eventTypeId"=${booking.eventTypeId}
 WHERE u.id=${userId} AND m."teamId"=${teamId} AND m.accepted AND NOT u.locked
 AND NOT EXISTS(SELECT 1 FROM "Host" other WHERE other."eventTypeId"=h."eventTypeId" AND other."isFixed" AND other."userId"<>u.id)
 FOR SHARE OF u,m,h`;
  if (hosts.length !== 1) unavailable();
  const duration = endTime.getTime() - startTime.getTime();
  const windows = input.candidateSlots.map(({ slotIso }, idx) => ({
    idx,
    starts: slotIso,
    ends: new Date(Date.parse(slotIso) + duration).toISOString(),
  }));
  // Filter all candidates in one query and never expose the identity or content of conflicting events.
  const rows = await tx.$queryRaw<{ idx: number }[]>`
 WITH slots AS (
 SELECT idx, starts AT TIME ZONE 'UTC' AS begins, ends AT TIME ZONE 'UTC' AS finishes
 FROM jsonb_to_recordset(${JSON.stringify(windows)}::jsonb) AS x(idx int,starts timestamptz,ends timestamptz)
 )
 SELECT idx FROM slots s
 WHERE s.begins>clock_timestamp() AT TIME ZONE 'UTC' AND s.begins<>${startTime}
 AND NOT EXISTS(SELECT 1 FROM "Booking" b WHERE b."userId"=${userId} AND b.id<>${booking.id}
 AND b.status::text IN ('accepted','pending','awaiting_host') AND b."startTime"<s.finishes AND b."endTime">s.begins)
 AND NOT EXISTS(SELECT 1 FROM "SelectedSlots" l WHERE l."userId"=${userId} AND l."releaseAt">now()
 AND l."slotUtcStartDate"<s.finishes AND l."slotUtcEndDate">s.begins)
 AND NOT EXISTS(SELECT 1 FROM "OutOfOfficeEntry" o WHERE o."userId"=${userId} AND o.start<s.finishes AND o."end">s.begins)
 AND NOT EXISTS(SELECT 1 FROM "CalendarCacheEvent" c JOIN "SelectedCalendar" a ON a.id=c."selectedCalendarId"
 WHERE a."userId"=${userId} AND c.status::text<>'cancelled' AND c.start<s.finishes AND c."end">s.begins)`;
  const accepted = new Set(rows.map((r) => r.idx));
  const slots = input.candidateSlots.filter((_, i) => accepted.has(i));
  if (!slots.length) unavailable();
  return { slots, sourceStart: startTime.toISOString(), durationMs: duration, hostId: userId };
}
export { availableCandidates };
