import { createHmac } from "node:crypto";
import type { PrismaTransaction } from "@calcom/prisma";
import type { AuthenticatedActor, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { AlcalenDomainInvariantError } from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";
import type { R22RebacCreateInput } from "./r22_rebac_prisma_repository";

function localId(value: string, prefix: string) {
  if (!value.startsWith(prefix)) return null;
  const num = value.slice(prefix.length);
  return /^[1-9]\d{0,9}$/.test(num) && Number(num) <= 2147483647 ? Number(num) : null;
}
function deny(): never {
  throw new AlcalenDomainInvariantError(
    403,
    "RESOURCE_FORBIDDEN",
    "Relationship is outside the permitted scope"
  );
}
async function activeAdmin(db: PrismaTransaction, actor: AuthenticatedActor) {
  const teamId = localId(actor.tenantId, "team-");
  const userId = localId(actor.actorId, "user-");
  if (!teamId || !userId || !actor.roles.includes("admin")) return null;
  return db.membership.findFirst({
    where: { teamId, userId, accepted: true, user: { locked: false }, role: { in: ["ADMIN", "OWNER"] } },
    select: {
      id: true,
      userId: true,
      teamId: true,
      role: true,
      updatedAt: true,
      team: { select: { isOrganization: true } },
    },
  });
}
async function authorizePrincipal(db: PrismaTransaction, decision: GuardDecision): Promise<GuardDecision> {
  if (!decision.ok) return decision;
  if (await activeAdmin(db, decision.actor)) return decision;
  return {
    ok: false,
    status: 403,
    headers: { "Cache-Control": "no-store" },
    body: { error: { code: "FORBIDDEN_ROLE", message: "Current workspace administrator required" } },
  };
}
async function validateGrant(
  db: PrismaTransaction,
  actor: AuthenticatedActor,
  tuple: R22RebacCreateInput,
  secret: string
) {
  const member = await activeAdmin(db, actor);
  if (!member) deny();
  const { teamId } = member;
  if (tuple.subjectType !== "user") deny();
  const userId = localId(tuple.subjectId, "usr-") ?? localId(tuple.subjectId, "user-");
  if (!userId) deny();
  const [subject] = await db.$queryRaw<{ id: number; role: string; updatedAt: Date | null }[]>`
 SELECT m.id,m.role::text,m."updatedAt" FROM "Membership" m JOIN users u ON u.id=m."userId"
 WHERE m."teamId"=${teamId} AND m."userId"=${userId} AND m.accepted AND NOT u.locked FOR SHARE OF m,u`;
  if (!subject) deny();
  const [admin] = await db.$queryRaw<{ role: string; updatedAt: Date | null }[]>`
 SELECT m.role::text,m."updatedAt" FROM "Membership" m JOIN users u ON u.id=m."userId"
 WHERE m.id=${member.id} AND m."teamId"=${teamId} AND m."userId"=${member.userId} AND m.accepted AND NOT u.locked FOR SHARE OF m,u`;
  if (!admin || admin.role !== member.role) deny();
  if (tuple.relation === "owner" && (admin.role !== "OWNER" || subject.role !== "OWNER")) deny();
  if (tuple.relation === "admin" && (admin.role !== "OWNER" || !["ADMIN", "OWNER"].includes(subject.role)))
    deny();
  if (tuple.objectType === "organization") {
    if (!member.team.isOrganization || tuple.objectId !== "org-" + teamId) deny();
  } else if (tuple.objectType === "team") {
    if (tuple.objectId !== actor.tenantId) deny();
  } else if (tuple.objectType === "booking") {
    const booking = await db.booking.findFirst({
      where: { uid: tuple.objectId, eventType: { teamId } },
      select: { id: true },
    });
    if (!booking) deny();
  } else if (tuple.objectType === "event_type") {
    const id = localId(tuple.objectId, "event-");
    if (!id || !(await db.eventType.findFirst({ where: { id, teamId }, select: { id: true } }))) deny();
  } else deny();
  const proof = createHmac("sha256", secret)
    .update(
      JSON.stringify([
        actor.tenantId,
        actor.actorId,
        member.id,
        admin,
        subject,
        tuple.objectType,
        tuple.objectId,
        tuple.relation,
      ])
    )
    .digest("hex");
  if (tuple.consistencyToken !== undefined && tuple.consistencyToken !== proof)
    throw new AlcalenDomainInvariantError(
      409,
      "STALE_CONSISTENCY_TOKEN",
      "Refresh permissions before retrying"
    );
  return proof;
}
export { authorizePrincipal, validateGrant };
