import * as routes from "../../app/api/v2/alcalen/crm-synced/route";
import { testTeamWorkspace } from "./team-workspace";

testTeamWorkspace({
  routes,
  ...{
    slug: "crm-synced",
    panel: "apps/web/components/alcalen/CrmLeadQualificationPanel.tsx",
    component: "CrmLeadQualificationPanelWorkspace",
    submit: "Check lead",
    remove: "Remove",
    fields: { "Business email": "intake@example.org", "Annual contract value in USD": "4500" },
    result: "example.org \u00b7 SMB \u00b7 preview",
    edit: "Withdraw consent",
  },
});
