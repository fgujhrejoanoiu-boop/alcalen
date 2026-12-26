import { createHmac } from "node:crypto";
import type { PrismaTransaction } from "@calcom/prisma";
import type { AuthenticatedActor } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { AlcalenDomainInvariantError } from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

function deny(): never {
  throw new AlcalenDomainInvariantError(403, "RESOURCE_FORBIDDEN", "Booking or team resource unavailable");
}
function unavailable(): never {
  throw new AlcalenDomainInvariantError(409, "SLOT_UNAVAILABLE", "Availability changed. Refresh and retry.");
}
function teamPrincipal(actor: AuthenticatedActor) {
  if (!/^team-[1-9]\d{0,9}$/.test(actor.tenantId) || !/^user-[1-9]\d{0,9}$/.test(actor.actorId)) deny();
  const teamId = Number(actor.tenantId.slice(5)),
    userId = Number(actor.actorId.slice(5));
  if (teamId > 2147483647 || userId > 2147483647) deny();
  return { teamId, userId };
}

async function lockTeamBooking(tx: PrismaTransaction, actor: AuthenticatedActor, bookingUid: string) {
  const { teamId, userId } = teamPrincipal(actor);
  const member = await tx.$queryRaw<
    { id: number }[]
  >`SELECT m.id FROM "Membership" m JOIN users u ON u.id=m."userId"
 WHERE m."teamId"=${teamId} AND m."userId"=${userId} AND m.accepted AND NOT u.locked
 AND m.role::text IN ('OWNER','ADMIN','owner','admin') FOR SHARE OF m`;
  if (!member.length) deny();
  const [booking] = await tx.$queryRaw<
    {
      id: number;
      eventTypeId: number;
      startTime: Date;
      endTime: Date;
      userId: number | null;
      status: string;
    }[]
  >`
 SELECT b.id,b."eventTypeId",b."startTime",b."endTime",b."userId",b.status::text
 FROM "Booking" b JOIN "EventType" e ON e.id=b."eventTypeId"
 WHERE b.uid=${bookingUid} AND e."teamId"=${teamId} FOR UPDATE OF b FOR SHARE OF e`;
  if (!booking) deny();
  return { ...booking, teamId };
}

interface AvailableHost {
  userId: number;
  weight: number;
  activeLoad: number;
  lastAssignedAt: number;
  fixed: boolean;
}
async function availableHosts(
  tx: PrismaTransaction,
  eventTypeId: number,
  teamId: number,
  ids: number[],
  start: Date,
  end: Date,
  existingSlotIds: number[] = []
) {
  // Acquire candidate locks in the same order across event types, including cross-team hosts.
  const hosts = await tx.$queryRaw<{ userId: number; weight: number | null; fixed: boolean }[]>`
 SELECT h."userId",h.weight,h."isFixed" AS fixed FROM "Host" h
 JOIN users u ON h."userId"=u.id
 JOIN "Membership" m ON m."userId"=u.id AND m."teamId"=${teamId}
 WHERE h."eventTypeId"=${eventTypeId} AND m.accepted AND NOT u.locked
 ORDER BY h."userId" FOR UPDATE OF u FOR SHARE OF h,m`;
  const allowed = new Set(hosts.map((host) => host.userId));
  if (ids.some((id) => !allowed.has(id))) deny();
  if (hosts.some((host) => host.fixed && !ids.includes(host.userId))) unavailable();
  const now = new Date();
  if (start <= now || end <= start) unavailable();
  const userId = { in: ids };
  const unexpired = { userId, releaseAt: { gt: now } };
  const dayStart = new Date(start);
  dayStart.setUTCHours(0, 0, 0, 0);
  const dayEnd = new Date(dayStart.getTime() + 86400000);
  const holds = await tx.selectedSlots.findMany({
    where: {
      ...unexpired,
      ...(existingSlotIds.length ? { id: { notIn: existingSlotIds } } : {}),
      slotUtcStartDate: { lt: end },
      slotUtcEndDate: { gt: start },
    },
    select: { userId: true },
  });
  // After acquiring the host locks, losing contenders only need the live lease check.
  const occupied = new Set(holds.map((h) => h.userId));
  if (ids.every((id) => occupied.has(id)) || hosts.some((h) => h.fixed && occupied.has(h.userId)))
    unavailable();
  const busy = await tx.booking.findMany({
    where: {
      userId,
      status: { in: ["ACCEPTED", "PENDING", "AWAITING_HOST"] },
      startTime: { lt: end },
      endTime: { gt: start },
    },
    select: { userId: true },
  });
  const leave = await tx.outOfOfficeEntry.findMany({
    where: { userId, start: { lt: end }, end: { gt: start } },
    select: { userId: true },
  });
  const blocked = new Set([...busy, ...leave, ...holds].map((x) => x.userId));
  if (ids.every((id) => blocked.has(id)) || hosts.some((h) => h.fixed && blocked.has(h.userId)))
    unavailable();
  const loads = await tx.booking.groupBy({
    by: ["userId"],
    where: {
      userId,
      status: { in: ["ACCEPTED", "PENDING", "AWAITING_HOST"] },
      startTime: { gte: dayStart, lt: dayEnd },
    },
    _count: { _all: true },
    _max: { updatedAt: true },
  });
  const pending = await tx.selectedSlots.groupBy({
    by: ["userId"],
    where: { ...unexpired, slotUtcStartDate: { gte: dayStart, lt: dayEnd } },
    _count: { _all: true },
    _max: { releaseAt: true },
  });
  const available: AvailableHost[] = [];
  for (const h of hosts) {
    if (!ids.includes(h.userId)) continue;
    if (blocked.has(h.userId)) {
      if (h.fixed) unavailable();
      continue;
    }
    const history = loads.find((x) => x.userId === h.userId),
      leases = pending.find((x) => x.userId === h.userId);
    available.push({
      userId: h.userId,
      fixed: h.fixed,
      weight: h.weight ?? 100,
      activeLoad: (history?._count._all ?? 0) + (leases?._count._all ?? 0),
      lastAssignedAt: Math.max(
        history?._max.updatedAt?.getTime() ?? 0,
        leases?._max.releaseAt?.getTime() ?? 0
      ),
    });
  }
  return available;
}

async function reserveHosts(
  tx: PrismaTransaction | undefined,
  actor: AuthenticatedActor,
  bookingUid: string,
  ids: number[],
  secret: string,
  rank: (hosts: AvailableHost[], now: number) => number[]
) {
  if (!tx) throw Error("A booking transaction is required");
  if (
    ids.length === 0 ||
    ids.length > 50 ||
    ids.some((id) => !Number.isSafeInteger(id) || id < 1 || id > 2147483647) ||
    new Set(ids).size !== ids.length
  )
    deny();
  const booking = await lockTeamBooking(tx, actor, bookingUid);
  if (booking.userId !== null || !["awaiting_host", "pending"].includes(booking.status)) unavailable();
  const { eventTypeId, teamId, startTime, endTime } = booking;
  const available = await availableHosts(tx, eventTypeId, teamId, ids, startTime, endTime);
  const now = Date.now();
  const chosen = rank(available, now);
  if (
    !chosen.length ||
    new Set(chosen).size !== chosen.length ||
    chosen.some((id) => !available.some((host) => host.userId === id)) ||
    available.some((h) => h.fixed && !chosen.includes(h.userId))
  )
    unavailable();
  const uid = createHmac("sha256", secret)
    .update("booking-hold:" + booking.id)
    .digest("hex");
  const releaseAt = new Date(Math.min(now + 120000, startTime.getTime()));
  if (
    releaseAt.getTime() <= now ||
    (await tx.selectedSlots.findFirst({ where: { uid, releaseAt: { gt: new Date(now) } } }))
  )
    unavailable();
  await tx.selectedSlots.deleteMany({ where: { uid, releaseAt: { lte: new Date(now) } } });
  const inserted = await tx.selectedSlots.createManyAndReturn({
    select: { id: true },
    data: chosen.map((userId) => ({
      userId,
      eventTypeId,
      uid,
      slotUtcStartDate: startTime,
      slotUtcEndDate: endTime,
      releaseAt,
    })),
  });
  return {
    bookingUid,
    heldHostIds: chosen,
    heldSlotIds: inserted.map((s) => s.id),
    holdExpiresAt: releaseAt.toISOString(),
    startTime: startTime.toISOString(),
    endTime: endTime.toISOString(),
  };
}
export { reserveHosts, lockTeamBooking, teamPrincipal, availableHosts };
export type { AvailableHost };
