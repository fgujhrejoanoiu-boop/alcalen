import * as primary from "../../apps/web/app/api/v2/alcalen/r22-rebac-sub-teams-org-hierarchy/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/rebac-subteams/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F62",
  ["r22-rebac-sub-teams-org-hierarchy", primary],
  ["rebac-subteams", alias],
  {
    orgId: "org-enterprise-01",
    parentTeamId: "team-revenue",
    subteamId: "subteam-emea-sales",
    subteamSlug: "emea-sales",
    inheritedRoles: ["admin", "operator"],
    delegatedAdminUserIds: ["usr-emea-lead"],
    strictIsolation: true,
    zedToken: "zed_tok_2026_12_19_001",
  },
  {
    invalid: [
      [{ strictIsolation: false }, 400],
      [{ subteamId: "team-revenue" }, 400],
      [{ delegatedAdminUserIds: ["op", "op"] }, 400],
      [{ subteamSlug: "../outside" }, 400],
    ],
  }
);
