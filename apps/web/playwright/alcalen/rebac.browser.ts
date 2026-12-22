import * as routes from "../../app/api/v2/alcalen/rebac/route";
import { testTeamWorkspace } from "./team-workspace";

testTeamWorkspace({
  routes,
  ...{
    slug: "rebac",
    panel: "apps/web/components/alcalen/R22RebacCrudPanel.tsx",
    component: "R22RebacCrudPanelWorkspace",
    submit: "Record permission",
    remove: "Remove relationship",
    fields: { "Member ID or me": "me" },
    result: "#viewer@user:user-",
    edit: "Revoke permission",
  },
});
