import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/r22-rebac-sub-teams-org-hierarchy/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/rebac-subteams/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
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
  },
  {
    "freezing a hierarchy drops inherited permission and cannot be reversed by an ordinary patch": async ({
      create,
      patch,
    }) => {
      const row = await create();
      await patch(row, { strictIsolation: false }, 400);
      const frozen = await patch(row, { status: "FROZEN" });
      expect(JSON.parse(frozen.payloadJson)).toMatchObject({
        strictIsolation: true,
        inheritedRoles: [],
        effectivePermissionCount: 0,
        delegatedAdminCount: 0,
        zedProofSignature: null,
      });
      await patch(frozen, { status: "ACTIVE" }, 409);
      const closed = await patch(frozen, { status: "ARCHIVED" });
      await patch(closed, { status: "ACTIVE" }, 409);
    },
  }
);
