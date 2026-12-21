import * as primary from "../../apps/web/app/api/v2/alcalen/attribution-utm-capture/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/r29-attribution-hidden-utm-capture/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F52",
  ["attribution-utm-capture", primary],
  ["r29-attribution-hidden-utm-capture", alias],
  {
    bookingUrl: "https://book.alcalen.example/exec?r29_click_id=r29_clk_live_1",
    r29ClickId: "r29_clk_live_1",
    utmSource: "google",
    utmMedium: "cpc",
    utmCampaign: "annual_upgrade",
    utmTerm: "calendar automation",
    utmContent: "search_ad_1",
    gdprConsentGranted: true,
    itpCookieStripped: true,
    r26DealId: "deal_r26_live_1",
    r07RoasMetricKey: "r07.roas.annual",
  },
  {
    invalid: [
      [{ bookingUrl: "http://booking.example" }, 400],
      [{ bookingUrl: "https://user@booking.example" }, 400],
    ],
  }
);
