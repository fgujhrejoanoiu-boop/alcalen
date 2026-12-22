import { z } from "zod";
import { teamQuery } from "../../../../../../../../core/booking-holds/team-query";

const request = z
  .object({
    query: z.string().trim().min(2).max(128),
    limit: z.number().int().min(1).max(50).default(20),
    beforeId: z.number().int().min(1).max(2147483647).optional(),
  })
  .strict();
const POST = teamQuery(request, async (db, teamId, { query, limit, beforeId }) => {
  // Match literally. Do not treat user-entered percent and underscore as SQL wildcards.
  const term = query.replace(/[\\%_]/g, "\\$&");
  const rows = await db.booking.findMany({
    where: {
      eventType: { teamId },
      status: { in: ["ACCEPTED", "PENDING", "AWAITING_HOST"] },
      ...(beforeId ? { id: { lt: beforeId } } : {}),
      OR: [{ uid: query }, { title: { contains: term, mode: "insensitive" } }],
    },
    select: { id: true, uid: true, startTime: true, endTime: true, status: true },
    orderBy: { id: "desc" },
    take: limit + 1,
  });
  const page = rows.slice(0, limit);
  return {
    hits: page.map(({ uid, startTime, endTime, status }) => ({ uid, startTime, endTime, status })),
    next: rows.length > limit ? page[page.length - 1].id : null,
  };
});
export { POST };
