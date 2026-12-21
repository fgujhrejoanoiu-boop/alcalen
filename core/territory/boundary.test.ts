import { expect, it } from "vitest";
import { territoryRouterCreateSchema as create } from "./territory_router_prisma_repository";

const valid = {
  accountDomain: "Enterprise-Example.io",
  geoRegion: "NA",
  firmographicTier: "enterprise",
  ownerAeId: "ae-na-west-14",
  crmDeltaCursor: "crm-cur-2026-09",
  routeAccuracyPct: 99.9,
  territoryNodes: ["crm-ingest", "geo-matcher", "ae-owner"],
  territoryEdges: [
    { from: "crm-ingest", to: "geo-matcher" },
    { from: "geo-matcher", to: "ae-owner" },
  ],
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { accountDomain: "https://untrusted.invalid" },
  { ownerAeId: "  " },
  { crmDeltaCursor: " " },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
