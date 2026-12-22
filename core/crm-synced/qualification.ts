import type { PrismaTransaction } from "@calcom/prisma";
import { z } from "zod";
import type { AuthenticatedActor } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { AlcalenDomainInvariantError } from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";
import { lockTeamBooking } from "../booking-holds/lease";

type QualificationTier = "ENTERPRISE" | "MID_MARKET" | "SMB";
function computeQualificationTier(value: number): QualificationTier {
  if (value >= 50000) return "ENTERPRISE";
  if (value >= 10000) return "MID_MARKET";
  return "SMB";
}
const contactSearch = z.object({
  total: z.literal(1),
  results: z
    .array(
      z.object({
        id: z.string().min(1),
        properties: z.object({ email: z.string().email(), hubspot_owner_id: z.string().regex(/^\d+$/) }),
      })
    )
    .length(1),
});
const ownerSchema = z.object({
  id: z.string().min(1),
  email: z.string().email(),
  archived: z.literal(false),
});
const credentialSchema = z.object({ accessToken: z.string().min(1), expiryDate: z.number().finite() });
function stale(): never {
  throw new AlcalenDomainInvariantError(
    409,
    "CRM_OWNER_UNAVAILABLE",
    "No unique active account owner. Refresh routing data."
  );
}
async function readHubSpotOwner(email: string, accessToken: string, send: typeof fetch = fetch) {
  const signal = AbortSignal.timeout(1200);
  const options = {
    headers: { "content-type": "application/json", authorization: "Bearer " + accessToken },
    signal,
    redirect: "error",
    cache: "no-store",
  } as const;
  const contacts = await send("https://api.hubapi.com/crm/v3/objects/contacts/search", {
    ...options,
    method: "POST",
    body: JSON.stringify({
      filterGroups: [{ filters: [{ propertyName: "email", operator: "EQ", value: email }] }],
      properties: ["email", "hubspot_owner_id"],
      limit: 2,
    }),
  });
  if (!contacts.ok) throw Error("Contact service unavailable");
  const parsed = contactSearch.safeParse(await contacts.json());
  if (!parsed.success) stale();
  const [contact] = parsed.data.results;
  if (contact.properties.email.toLowerCase() !== email.toLowerCase()) stale();
  const ownerId = contact.properties.hubspot_owner_id;
  const ownerResponse = await send("https://api.hubapi.com/crm/v3/owners/" + ownerId, options);
  if (ownerResponse.status === 404) stale();
  if (!ownerResponse.ok) throw Error("Owner service unavailable");
  const owner = ownerSchema.safeParse(await ownerResponse.json());
  if (!owner.success || owner.data.id !== ownerId) stale();
  return owner.data.email.toLowerCase();
}

interface Lookup {
  bookingUid?: string;
  crmProvider: string;
  leadEmail: string;
  companyDomain: string;
  consentVersion?: string;
  gdprConsentGranted?: boolean;
  spamScore?: number;
}
async function qualifyBooking(
  tx: PrismaTransaction | undefined,
  actor: AuthenticatedActor,
  input: Lookup,
  payload: Record<string, unknown>
) {
  if (input.gdprConsentGranted === false || (input.spamScore ?? 0) >= 50)
    throw new AlcalenDomainInvariantError(403, "ROUTING_BLOCKED", "Submission is ineligible for routing");
  if (!input.bookingUid) return { ...payload, decision: "preview" };
  if (!input.gdprConsentGranted || !input.consentVersion)
    throw new AlcalenDomainInvariantError(
      403,
      "CONSENT_REQUIRED",
      "Consent is required for an account lookup"
    );
  if (input.crmProvider !== "hubspot")
    throw new AlcalenDomainInvariantError(
      422,
      "CRM_PROVIDER_UNSUPPORTED",
      "This provider does not support a live owner lookup"
    );
  if (input.leadEmail.split("@")[1].toLowerCase() !== input.companyDomain)
    throw new AlcalenDomainInvariantError(
      422,
      "DOMAIN_MISMATCH",
      "The submitted account does not match this contact"
    );
  if (!tx) throw Error("A booking transaction is required");
  const booking = await lockTeamBooking(tx, actor, input.bookingUid);
  if (!["pending", "awaiting_host", "accepted"].includes(booking.status)) stale();
  const attendee = await tx.attendee.findFirst({
    where: { bookingId: booking.id, email: { equals: input.leadEmail, mode: "insensitive" } },
    select: { id: true },
  });
  if (!attendee)
    throw new AlcalenDomainInvariantError(403, "CONTACT_FORBIDDEN", "Booking contact unavailable");
  const credentials = await tx.credential.findMany({
    where: { teamId: booking.teamId, type: "hubspot_crm", appId: "hubspot", invalid: false },
    select: { key: true },
    take: 2,
  });
  if (credentials.length !== 1) throw Error("A single team CRM credential is required");
  const key = credentialSchema.parse(credentials[0].key);
  if (key.expiryDate <= Date.now() + 1200) throw Error("CRM credential requires renewal");
  const email = await readHubSpotOwner(input.leadEmail, key.accessToken);
  const owners = await tx.$queryRaw<
    { userId: number }[]
  >`SELECT m."userId" FROM "Membership" m JOIN users u ON u.id=m."userId" WHERE m."teamId"=${booking.teamId} AND m.accepted AND NOT u.locked AND lower(u.email)=lower(${email}) ORDER BY m."userId" LIMIT 2 FOR SHARE OF m,u`;
  if (owners.length !== 1) stale();
  return {
    ...payload,
    bookingUid: input.bookingUid,
    ownerUserId: owners[0].userId,
    gdprConsentGranted: true,
    consentVersion: input.consentVersion,
    decision: "qualified",
    verifiedAt: new Date().toISOString(),
  };
}
export { computeQualificationTier, qualifyBooking, readHubSpotOwner };
export type { QualificationTier };
