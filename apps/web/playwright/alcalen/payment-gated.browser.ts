import * as routes from "../../app/api/v2/alcalen/payment-gated/route";
import { testTeamWorkspace } from "./team-workspace";

testTeamWorkspace({
  routes,
  ...{
    slug: "payment-gated",
    panel: "apps/web/components/alcalen/PaymentGatedConsultationPanel.tsx",
    component: "PaymentGatedConsultationPanelWorkspace",
    submit: "Verify quote",
    remove: "Remove quote",
    fields: { "Amount in minor units": "2400", "No-show fee percentage": "25" },
    result: "USD 6.00 no-show fee",
    checkout: true,
  },
});
