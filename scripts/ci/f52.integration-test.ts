import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/attribution-utm-capture/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/r29-attribution-hidden-utm-capture/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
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
  },
  {
    "withdrawal clears the complete attribution chain": async ({ create, patch }) => {
      const row = await create();
      await patch(row, { r26DealId: "foreign" }, 400);
      const closed = await patch(row, { gdprConsentGranted: false });
      expect(JSON.parse(closed.payloadJson)).toMatchObject({
        utmSource: null,
        utmMedium: null,
        utmCampaign: null,
        utmTerm: null,
        utmContent: null,
        r26DealId: null,
        r07RoasMetricKey: null,
        capturedClickId: null,
        aggregateCampaignChannel: null,
        utmRetentionPct: 0,
      });
      await patch(closed, { status: "ACTIVE" }, 409);
    },
    "never stores marketing identifiers after initial denial": async ({ create }) => {
      const row = await create({ gdprConsentGranted: false });
      expect(JSON.parse(row.payloadJson)).toMatchObject({
        utmCampaign: null,
        r07RoasMetricKey: null,
        aggregateCampaignChannel: null,
        r26DealId: null,
        capturedClickId: null,
      });
    },
  }
);
