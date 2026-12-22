import { prisma } from "@calcom/prisma";
import { createDbAlcalenAuthResolver } from "../../../api/v2/src/modules/alcalen/alcalen-db-auth";
import { loadAlcalenEnv, runtimeEnv } from "../../../api/v2/src/modules/alcalen/alcalen-env";

async function bookingTeam(cookie: string | null, team: string) {
  if (!cookie) return { state: "login" } as const;
  if (!/^[1-9]\d{0,9}$/.test(team) || Number(team) > 2147483647) return { state: "denied" } as const;
  const resolve = createDbAlcalenAuthResolver({
    prisma,
    signingSecret: loadAlcalenEnv(runtimeEnv).ALCALEN_SIGNING_SECRET,
    sessionSecret: runtimeEnv.NEXTAUTH_SECRET,
  });
  const auth = await resolve({
    headers: { cookie },
    requestedTenantId: "team-" + team,
    requiredRoles: ["admin"],
  });
  if (!auth.ok) return auth.status === 401 ? ({ state: "login" } as const) : ({ state: "denied" } as const);
  const memberships = await prisma.membership.findMany({
    where: {
      userId: Number(auth.actor.actorId.slice(5)),
      accepted: true,
      user: { locked: false },
      role: { in: ["OWNER", "ADMIN"] },
    },
    select: { team: { select: { id: true, name: true } } },
    orderBy: { teamId: "asc" },
  });
  const teams = memberships.map(({ team }) => team);
  if (!teams.some(({ id }) => id === Number(team))) return { state: "denied" } as const;
  return { state: "granted", teamId: Number(team), teams } as const;
}
export { bookingTeam };
