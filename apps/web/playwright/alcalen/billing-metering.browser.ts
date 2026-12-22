import * as routes from "../../app/api/v2/alcalen/billing-metering/route";
import { testTeamWorkspace } from "./team-workspace";

testTeamWorkspace({
  routes,
  ...{
    slug: "billing-metering",
    panel: "apps/web/components/alcalen/BillingMeteringCrudPanel.tsx",
    component: "BillingMeteringCrudPanelWorkspace",
    submit: "Save reading",
    remove: "Remove reading",
    fields: {
      "UTC month (YYYY-MM)": "2026-12",
      "Meter name": "bookings_confirmed",
      "Included units": "1000",
      "Used units": "1250",
      "Price per extra unit in cents": "4",
    },
    result:
      "Preview \u00b7 2026-12 \u00b7 bookings_confirmed \u00b7 1250 units \u00b7 1000 cents over allowance",
  },
});
