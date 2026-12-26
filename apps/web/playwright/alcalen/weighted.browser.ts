import * as routes from "../../app/api/v2/alcalen/weighted/route";
import { testTeamWorkspace } from "./team-workspace";

testTeamWorkspace({
  routes,
  ...{
    slug: "weighted",
    panel: "apps/web/components/alcalen/WeightedRoundRobinPanel.tsx",
    component: "WeightedRoundRobinPanelWorkspace",
    submit: "Evaluate routing",
    remove: "Remove or release",
    fields: {
      "Pool name": "Enterprise",
      "Host IDs, comma-separated": "3, 4",
      "Host response times in ms, in order": "150, 250",
      "Target response time in ms": "180",
    },
    result: "Enterprise \u00b7 Host 3 \u00b7 Preview",
    edit: "Pause",
  },
});
