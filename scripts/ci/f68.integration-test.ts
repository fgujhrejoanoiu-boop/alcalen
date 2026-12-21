import * as primary from "../../apps/web/app/api/v2/alcalen/booking-conversion-no-show-bi-r07/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/conversion-noshow-bi/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F68",
  ["booking-conversion-no-show-bi-r07", primary],
  ["conversion-noshow-bi", alias],
  {
    funnelId: "funnel-enterprise-demo",
    windowPeriod: "30d",
    pageViews: 1000,
    slotSelections: 320,
    confirmedBookings: 200,
    completedMeetings: 170,
    noShowCount: 30,
    r07DatasetRef: "r07_booking_funnel_v1",
    queryLatencyMs: 110,
  },
  {
    invalid: [
      [{ completedMeetings: 171 }, 400],
      [{ pageViews: 0 }, 400],
      [{ confirmedBookings: 321 }, 400],
    ],
  }
);
