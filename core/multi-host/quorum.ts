import { z } from "zod";

const panelConstraints = z
  .object({
    requiredHostIds: z.array(z.string().min(1).max(64)).max(50).default([]),
    attendeeCount: z.number().int().positive().max(10000),
    requiredEquipment: z.array(z.string().trim().min(1).max(60)).max(32).default([]),
    rooms: z
      .array(
        z
          .object({
            roomId: z.string().min(1).max(64),
            capacity: z.number().int().positive(),
            equipmentTags: z.array(z.string().max(60)).max(32),
            available: z.boolean(),
          })
          .strict()
      )
      .max(50)
      .default([]),
    votes: z
      .array(
        z
          .object({ participantId: z.string().min(1).max(128), vote: z.enum(["yes", "if-needed", "no"]) })
          .strict()
      )
      .max(200)
      .default([]),
    requiredVotes: z.number().int().min(0).max(200).default(0),
  })
  .strict()
  .superRefine((input, ctx) => {
    for (const ids of [
      input.votes.map((v) => v.participantId),
      input.rooms.map((r) => r.roomId),
      input.requiredHostIds,
    ]) {
      if (ids.length !== new Set(ids).size)
        ctx.addIssue({ code: "custom", message: "Duplicate participant, room or host" });
    }
  });
function evaluateQuorum(available: string[], quorum: number, constraints?: z.infer<typeof panelConstraints>) {
  const required = constraints?.requiredHostIds ?? [];
  const rooms = constraints?.rooms ?? [];
  const roomRequired = rooms.length > 0 || Boolean(constraints?.requiredEquipment.length);
  const room = rooms
    .filter(
      (r) =>
        r.available &&
        r.capacity >= (constraints?.attendeeCount ?? 0) &&
        constraints?.requiredEquipment.every((tag) => r.equipmentTags.includes(tag))
    )
    .sort((a, b) => a.capacity - b.capacity || a.roomId.localeCompare(b.roomId, "en"))[0];
  const votes = constraints?.votes.filter((v) => v.vote === "yes").length ?? 0;
  const hosts = Array.from(new Set([...required, ...available])).slice(0, Math.max(required.length, quorum));
  const ok =
    hosts.length >= quorum &&
    required.every((id) => available.includes(id)) &&
    votes >= (constraints?.requiredVotes ?? 0) &&
    (!roomRequired || !!room);
  return {
    quorumSatisfied: ok,
    selectedHostIds: ok ? hosts : [],
    proposedRoomId: room?.roomId ?? null,
    yesVotes: votes,
  };
}
export { panelConstraints, evaluateQuorum };
