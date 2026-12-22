import * as routes from "../../app/api/v2/alcalen/onboarding-importer/route";
import { testTeamWorkspace } from "./team-workspace";

testTeamWorkspace({
  routes,
  ...{
    slug: "onboarding-importer",
    panel: "apps/web/components/alcalen/OnboardingImporterCrudPanel.tsx",
    component: "OnboardingImporterCrudPanelWorkspace",
    submit: "Stage template",
    remove: "Remove staged import",
    fields: {
      "Workspace slug": "office-hours",
      "Time zone": "Europe/London",
      "Original template ID": "consult-18",
      "Template title": "Welcome visit",
      "Duration in minutes": "30",
      "Observed page load (LCP in ms)": "640",
    },
    result: "office-hours \u00b7 Europe/London \u00b7 IMPORT \u00b7 1 staged",
    edit: "Review templates",
  },
});
