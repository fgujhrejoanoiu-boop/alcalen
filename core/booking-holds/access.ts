import type { PrismaTransaction } from "@calcom/prisma";
import type { GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";

// Recheck the membership even on an idempotent replay. A signed claim can outlive the assignment.
async function authorizeBookingTeam(db: PrismaTransaction, decision: GuardDecision): Promise<GuardDecision> {
  if (!decision.ok || !decision.actor.tenantId.startsWith("team-")) return decision;
  const { actor } = decision;
  const team = /^team-([1-9]\d{0,9})$/.exec(actor.tenantId);
  const user = /^user-([1-9]\d{0,9})$/.exec(actor.actorId);
  if (
    team &&
    user &&
    Number(team[1]) <= 2147483647 &&
    Number(user[1]) <= 2147483647 &&
    actor.roles.includes("admin")
  ) {
    const [member] = await db.$queryRaw<
      { id: number }[]
    >`SELECT m.id FROM "Membership" m JOIN users u ON u.id=m."userId"
 WHERE m."teamId"=${Number(team[1])} AND m."userId"=${Number(user[1])} AND m.accepted AND NOT u.locked AND m.role::text IN ('ADMIN','OWNER','admin','owner') FOR SHARE OF m`;
    if (member) return decision;
  }
  return {
    ok: false,
    status: 403,
    body: { error: { code: "FORBIDDEN_ROLE", message: "Current team administrator required" } },
    headers: { "Cache-Control": "no-store" },
  };
}
export { authorizeBookingTeam };
