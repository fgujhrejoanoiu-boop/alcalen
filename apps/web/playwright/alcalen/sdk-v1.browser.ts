import * as routes from "../../app/api/v2/alcalen/sdk-v1/route";
import { testTeamWorkspace } from "./team-workspace";

testTeamWorkspace({
  routes,
  ...{
    slug: "sdk-v1",
    panel: "apps/web/components/alcalen/SdkV1CrudPanel.tsx",
    component: "SdkV1CrudPanelWorkspace",
    submit: "Register manifest",
    remove: "Remove manifest",
    fields: {
      "Specification ID": "scheduling",
      "Schema revision": "v1.0.0",
      "API scopes": "bookings:read, bookings:write",
      "Detected breaking changes": "0",
      "Gateway overhead in ms": "7.2",
    },
    result:
      "scheduling \u00b7 v1.0.0 \u00b7 typescript \u00b7 FROZEN_COMPATIBLE \u00b7 bookings:read, bookings:write",
    edit: "Revoke manifest",
  },
});
