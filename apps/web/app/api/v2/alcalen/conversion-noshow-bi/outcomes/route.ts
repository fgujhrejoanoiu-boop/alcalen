import { z } from "zod";
import { teamQuery } from "../../../../../../../../core/booking-holds/team-query";
import { runtimeEnv } from "../../../../../../../api/v2/src/modules/alcalen/alcalen-env";

const request = z.object({ days: z.union([z.literal(7), z.literal(30), z.literal(90)]) }).strict();
const rules = z.record(z.array(z.string().min(1).max(64)).min(1));
const POST = teamQuery(request, async (db, teamId, { days }) => {
  const tenant = "team-" + teamId;
  const policy = rules.parse(JSON.parse(runtimeEnv.ALCALEN_ANALYTICS_CONSENT_VERSIONS ?? "{}"));
  if (!Object.hasOwn(policy, tenant)) return { enabled: false };
  // Only include consent versions explicitly approved for analytics. A withdrawn grant loses its booking UID.
  const [totals] = await db.$queryRaw<{ confirmed: number; noShows: number }[]>`
 SELECT count(*)::int AS confirmed,
 (count(*) FILTER (WHERE b."noShowHost" OR EXISTS(
 SELECT 1 FROM "Attendee" a WHERE a."bookingId"=b.id AND a."noShow")))::int AS "noShows"
 FROM "Booking" b JOIN "EventType" e ON b."eventTypeId"=e.id
 WHERE e."teamId"=${teamId} AND b.status::text='accepted'
 AND b."endTime" BETWEEN (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - ${days} * interval '1 day' AND (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
 AND EXISTS(SELECT 1 FROM alcalen_core_f02_state_f02 c WHERE c.tenant_id=${tenant} AND c.deleted_at IS NULL AND c.status IN ('ACTIVE','QUALIFIED')
 AND c.payload_json::jsonb->>'bookingUid'=b.uid
 AND c.payload_json::jsonb->'gdprConsentGranted'='true'::jsonb
 AND c.payload_json::jsonb->>'consentVersion'=ANY(${policy[tenant]}::text[]))`;
  return {
    enabled: true,
    days,
    confirmed: totals.confirmed,
    noShows: totals.noShows,
    noShowRatePct: totals.confirmed ? Math.round((10000 * totals.noShows) / totals.confirmed) / 100 : null,
  };
});
export { POST };
