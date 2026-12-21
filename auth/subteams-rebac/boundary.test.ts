import { expect, it } from "vitest";
import { rebacSubteamHierarchyCreateSchema as create } from "./r22_rebac_subteams_org_hierarchy_prisma_repository";

const valid = {
  orgId: "org-enterprise-01",
  parentTeamId: "team-revenue",
  subteamId: "subteam-emea-sales",
  subteamSlug: "emea-sales",
  inheritedRoles: ["admin", "operator"],
  delegatedAdminUserIds: ["usr-emea-lead"],
  strictIsolation: true,
  zedToken: "zed_tok_2026_12_19_001",
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { strictIsolation: false },
  { subteamId: "team-revenue" },
  { delegatedAdminUserIds: ["op", "op"] },
  { subteamSlug: "../outside" },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
