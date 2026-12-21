import * as primary from "../../apps/web/app/api/v2/alcalen/embedded-analytics/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/r37-embedded-analytics-executive-dashboards/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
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
  }
);
