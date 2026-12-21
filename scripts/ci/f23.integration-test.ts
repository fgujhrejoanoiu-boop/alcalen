import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/embedded-analytics/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/r37-embedded-analytics-executive-dashboards/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F23",
  ["embedded-analytics", primary],
  ["r37-embedded-analytics-executive-dashboards", alias],
  {
    dashboardId: "exec-bookings-funnel-v1",
    embedTtlSeconds: 300,
    rlsFilters: { region: "us-east", team: "enterprise" },
    renderLatencyMs: 140,
  },
  {
    invalid: [
      [{ rlsFilters: { tenantId: "another" } }, 400],
      [{ embedTtlSeconds: 901 }, 400],
      [{ rlsFilters: { role: "admin" } }, 400],
    ],
  },
  {
    "prevents reactivation after REVOKED": async ({ create, patch }) => {
      const row = await create();
      await patch(row, { embedTtlSeconds: 3600 }, 400);
      const closed = await patch(row, { status: "REVOKED" });
      expect(closed.status).toBe("REVOKED");
      expect(JSON.parse(closed.payloadJson)).toMatchObject({
        embedTokenIssued: false,
        embedTokenFingerprint: null,
        rlsPredicateDigest: null,
        embedTtlSeconds: 0,
      });
      await patch(closed, { status: "ACTIVE" }, 409);
    },
  }
);
