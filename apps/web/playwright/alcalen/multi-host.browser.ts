import * as routes from "../../app/api/v2/alcalen/multi-host/route";
import { testTeamWorkspace } from "./team-workspace";

testTeamWorkspace({
  routes,
  ...{
    slug: "multi-host",
    panel: "apps/web/components/alcalen/MultiHostPanelBookingPanel.tsx",
    component: "MultiHostPanelBookingPanelWorkspace",
    submit: "Evaluate panel",
    remove: "Remove or release",
    fields: { "Panel name": "Seasonal", "Host IDs, comma-separated": "2, 5", "Required hosts": "2" },
    result: "Seasonal \u00b7 Quorum met \u00b7 Preview",
  },
});
