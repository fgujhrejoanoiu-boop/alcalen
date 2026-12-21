import type { PrismaTransaction } from "@calcom/prisma";
import { z } from "zod";
import type { AuthenticatedActor } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import { AlcalenDomainInvariantError } from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const windowSchema = z.string().regex(/^[1-9]\d{3}-(?:0[1-9]|1[0-2])$/);
const plan = z.object({
  tier: z.enum(["TEAM", "PRO", "ENTERPRISE"]),
  featureId: z.string().regex(/^R18-F(?:0[1-9]|[1-7]\d|80)$/),
  includedUnits: z.number().int().min(0).max(1e9),
  overageUnitPriceCents: z.number().int().min(0).max(1e6),
});
function utcWindow(window: string) {
  const start = new Date(windowSchema.parse(window) + "-01T00:00:00Z");
  return { gte: start, lt: new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1)) };
}
function denied(): never {
  throw new AlcalenDomainInvariantError(
    403,
    "BILLING_FORBIDDEN",
    "A current workspace subscription and administrator are required"
  );
}
async function measureLedger(
  tx: PrismaTransaction | undefined,
  actor: AuthenticatedActor,
  window: string,
  meter: string
) {
  if (
    !tx ||
    !actor.roles.includes("admin") ||
    !/^team-[1-9]\d{0,8}$/.test(actor.tenantId) ||
    !/^user-[1-9]\d{0,8}$/.test(actor.actorId)
  )
    denied();
  const teamId = Number(actor.tenantId.slice(5));
  const member = await tx.membership.findFirst({
    where: {
      teamId,
      userId: Number(actor.actorId.slice(5)),
      accepted: true,
      role: { in: ["OWNER", "ADMIN"] },
      user: { locked: false },
    },
    select: { team: { select: { isOrganization: true } } },
  });
  if (!member) denied();
  const where = { teamId };
  const sub = member.team.isOrganization
    ? await tx.organizationBilling.findUnique({ where })
    : await tx.teamBilling.findUnique({ where });
  const now = new Date();
  if (
    !sub ||
    !["active", "trialing"].includes(sub.status.toLowerCase()) ||
    (sub.subscriptionStart && sub.subscriptionStart > now) ||
    (sub.subscriptionEnd && sub.subscriptionEnd <= now) ||
    (sub.status.toLowerCase() === "trialing" &&
      (!sub.subscriptionTrialEnd || sub.subscriptionTrialEnd <= now))
  )
    denied();
  const policy = z.record(z.record(plan)).parse(JSON.parse(runtimeEnv.ALCALEN_METER_POLICY ?? "{}"));
  const rules = Object.hasOwn(policy, sub.planName) ? policy[sub.planName] : null;
  if (!rules || !Object.hasOwn(rules, meter)) denied();
  const rule = rules[meter];
  if (rule.featureId === "R18-F20") denied();
  const period = utcWindow(window);
  if (period.gte > now || (sub.subscriptionStart && period.lt <= sub.subscriptionStart)) denied();
  if (sub.subscriptionStart && period.gte < sub.subscriptionStart) period.gte = sub.subscriptionStart;
  if (period.lt > now) period.lt = now;
  const aggregate = await tx.alcalenUsageLedger.aggregate({
    where: { tenantId: actor.tenantId, featureId: rule.featureId, createdAt: period },
    _sum: { unitsConsumed: true },
  });
  const consumedUnits = aggregate._sum.unitsConsumed ?? 0;
  if (consumedUnits < 0 || !Number.isSafeInteger(consumedUnits * rule.overageUnitPriceCents))
    throw Error("Meter overflow");
  const activeHosts = await tx.booking.groupBy({
    by: ["userId"],
    where: {
      eventType: { teamId },
      userId: { not: null },
      user: { locked: false, teams: { some: { teamId, accepted: true } } },
      status: "ACCEPTED",
      startTime: period,
    },
  });

  return {
    planTier: rule.tier,
    includedUnits: rule.includedUnits,
    overageUnitPriceCents: rule.overageUnitPriceCents,
    consumedUnits,
    activeSeatEstimate: activeHosts.length,
    billingWindow: window,
    meterName: meter,
  };
}
export { measureLedger, utcWindow, windowSchema };
