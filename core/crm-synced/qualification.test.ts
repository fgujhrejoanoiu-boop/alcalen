import { expect, it, vi } from "vitest";
import { computeQualificationTier, qualifyBooking, readHubSpotOwner } from "./qualification";

it.each([
  [0, "SMB"],
  [9999.99, "SMB"],
  [10000, "MID_MARKET"],
  [49999.99, "MID_MARKET"],
  [50000, "ENTERPRISE"],
] as const)("classifies %d at exact contract boundaries", (value, tier) => {
  expect(computeQualificationTier(value)).toBe(tier);
});
const contact = { id: "4", properties: { email: "lead@example.invalid", hubspot_owner_id: "33" } };
const actor = {
  tenantId: "team-6",
  actorId: "user-13",
  roles: ["admin"],
  tokenType: "bearer",
  issuedAt: 1,
  expiresAt: 2,
} as const;
const input = {
  bookingUid: "bt",
  crmProvider: "hubspot",
  leadEmail: contact.properties.email,
  companyDomain: "example.invalid",
};
it("requires consent and rejects spam before a network call", async () => {
  await expect(qualifyBooking(undefined, actor, input, {})).rejects.toMatchObject({
    code: "CONSENT_REQUIRED",
  });
  await expect(
    qualifyBooking(undefined, actor, { ...input, gdprConsentGranted: true, spamScore: 50 }, {})
  ).rejects.toMatchObject({ code: "ROUTING_BLOCKED" });
});
it("validates the contact and active owner with one deadline and no redirects", async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ total: 1, results: [contact] }))
    .mockResolvedValueOnce(Response.json({ id: "33", archived: false, email: "Owner@example.invalid" }));
  expect(await readHubSpotOwner(input.leadEmail, "private", send)).toBe("owner@example.invalid");
  expect(send.mock.calls[1][0]).toBe("https://api.hubapi.com/crm/v3/owners/33");
  expect(send.mock.calls[1][1]?.signal).toBe(send.mock.calls[0][1]?.signal);
  expect(send.mock.calls[1][1]?.redirect).toBe("error");
});
it("does not route a deleted owner to a previous account", async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ total: 1, results: [contact] }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  await expect(readHubSpotOwner(input.leadEmail, "private", send)).rejects.toMatchObject({
    code: "CRM_OWNER_UNAVAILABLE",
  });
});
it("propagates transport timeouts and stops before owner lookup", async () => {
  const send = vi.fn<typeof fetch>().mockRejectedValueOnce(new DOMException("Timeout", "TimeoutError"));
  await expect(readHubSpotOwner(input.leadEmail, "private", send)).rejects.toMatchObject({
    name: "TimeoutError",
  });
  expect(send).toHaveBeenCalledTimes(1);
});
