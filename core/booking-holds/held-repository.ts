import { createHmac } from "node:crypto";
import type { PrismaTransaction } from "@calcom/prisma";
import { z } from "zod";
import {
  AlcalenDomainInvariantError,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";
import { availableHosts } from "./lease";

const holdSchema = z.object({
  bookingUid: z.string().min(1),
  heldHostIds: z.array(z.number().int().positive()).nonempty(),
  holdExpiresAt: z.string().datetime(),
  heldSlotIds: z.array(z.number().int().positive()).nonempty(),
  startTime: z.string().datetime(),
  endTime: z.string().datetime(),
});
function stale(): never {
  throw new AlcalenDomainInvariantError(
    409,
    "HOLD_EXPIRED",
    "Availability changed. Request a fresh reservation."
  );
}
class HeldBookingRepository extends PrismaAlcalenStateRepository {
  constructor(
    private readonly tx: PrismaTransaction | undefined,
    private readonly secret: string,
    ...args: ConstructorParameters<typeof PrismaAlcalenStateRepository>
  ) {
    super(...args);
  }
  private async binding(tenantId: string, raw: unknown, ensureActive: boolean) {
    const hold = holdSchema.parse(raw);
    if (!this.tx) throw Error("Booking access requires a transaction");
    const [booking] = await this.tx.$queryRaw<
      {
        id: number;
        eventTypeId: number;
        startTime: Date;
        endTime: Date;
        status: string;
        userId: number | null;
      }[]
    >`
 SELECT b.id,b."eventTypeId",b."startTime",b."endTime",b.status::text,b."userId"
 FROM "Booking" b JOIN "EventType" e ON e.id=b."eventTypeId" WHERE b.uid=${hold.bookingUid} AND e."teamId"=${Number(tenantId.slice(5))} FOR UPDATE OF b FOR SHARE OF e`;
    if (!booking) stale();
    const releaseAt = new Date(hold.holdExpiresAt);
    const where = {
      id: { in: hold.heldSlotIds },
      uid: createHmac("sha256", this.secret)
        .update("booking-hold:" + booking.id)
        .digest("hex"),
      eventTypeId: booking.eventTypeId,
      releaseAt,
      userId: { in: hold.heldHostIds },
      slotUtcStartDate: new Date(hold.startTime),
      slotUtcEndDate: new Date(hold.endTime),
    };
    if (
      ensureActive &&
      (releaseAt.getTime() <= Date.now() ||
        booking.userId !== null ||
        !["awaiting_host", "pending"].includes(booking.status) ||
        booking.startTime.toISOString() !== hold.startTime ||
        booking.endTime.toISOString() !== hold.endTime ||
        (await this.tx.selectedSlots.count({ where })) !== hold.heldHostIds.length)
    )
      stale();
    if (ensureActive) {
      const hosts = await availableHosts(
        this.tx,
        booking.eventTypeId,
        Number(tenantId.slice(5)),
        hold.heldHostIds,
        booking.startTime,
        booking.endTime,
        hold.heldSlotIds
      );
      if (hosts.length !== hold.heldHostIds.length || releaseAt.getTime() <= Date.now()) stale();
    }
    return where;
  }
  override async createOrDeduplicate(
    params: Parameters<PrismaAlcalenStateRepository["createOrDeduplicate"]>[0]
  ) {
    const out = await super.createOrDeduplicate(params);
    if (out.deduplicated) {
      const data = JSON.parse(out.record.payloadJson);
      if (data.reservation === "held") await this.binding(params.tenantId, data, true);
    }
    return out;
  }
  override async softDelete(tenantId: string, id: string, expectedVersion?: number) {
    const row = await this.findActiveById(tenantId, id);
    if (!row) return false;
    const data = JSON.parse(row.payloadJson);
    if (data.reservation !== "held") return super.softDelete(tenantId, id, expectedVersion);
    if (expectedVersion === undefined || expectedVersion !== row.version) stale();
    const where = await this.binding(tenantId, data, false);
    const removed = await super.softDelete(tenantId, id, expectedVersion);
    if (!this.tx) throw Error("Booking access requires a transaction");
    if (removed) await this.tx.selectedSlots.deleteMany({ where });
    return removed;
  }
}
export { HeldBookingRepository };
