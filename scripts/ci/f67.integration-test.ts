import * as primary from "../../apps/web/app/api/v2/alcalen/r03-bi-directional-workflow-triggers/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/workflow-triggers/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F67",
  ["r03-bi-directional-workflow-triggers", primary],
  ["workflow-triggers", alias],
  {
    workflowId: "wf-r03-booking-sync",
    direction: "bidirectional",
    triggerEvent: "booking.created",
    r03EndpointUrl: "https://r03.meridian.test/hooks/alcalen",
    retryMaxAttempts: 5,
    webhookSigningKey: "whsec_live_super_secret_key_998877",
    dispatchLatencyMs: 120,
  },
  {
    invalid: [
      [{ r03EndpointUrl: "https://r03.example/path?key=exposed" }, 400],
      [{ r03EndpointUrl: "https://r03.example/path#token" }, 400],
      [{ webhookSigningKey: "                " }, 400],
    ],
  }
);
