import { afterEach, expect, it, vi } from "vitest";
import {
  buildFederationMarketplacePayload,
  partnerCapabilities,
  federationMarketplaceCreateSchema as schema,
} from "./federation_marketplace_prisma_repository";

afterEach(() => vi.unstubAllEnvs());
const grant = {
  tenantId: "org",
  partnerOrgId: "partner",
  capabilities: ["booking.read"],
  expiresAt: new Date(Date.now() + 60000).toISOString(),
};
it("denies ambiguous, expired, foreign and wildcard grants", () => {
  for (const data of [
    [],
    [grant, grant],
    [{ ...grant, expiresAt: new Date(0).toISOString() }],
    [{ ...grant, tenantId: "other" }],
    [{ ...grant, capabilities: ["*"] }],
  ])
    expect(partnerCapabilities("org", "partner", JSON.stringify(data))).toEqual([]);
});
it("intersects client requests with server grants and fails closed after revocation", () => {
  const caps = ["booking.read", "booking.write"];
  const data = schema.parse({
    partnerOrgId: "partner",
    offeredCapabilities: caps,
    requestedCapabilities: caps,
  });
  const resolve = () =>
    buildFederationMarketplacePayload(data, "org", "secret", false).negotiatedCapabilities;
  vi.stubEnv("ALCALEN_PARTNER_GRANTS", JSON.stringify([grant]));
  expect(resolve()).toEqual(["booking.read"]);
  vi.stubEnv("ALCALEN_PARTNER_GRANTS", "[]");
  expect(resolve()).toEqual([]);
});
