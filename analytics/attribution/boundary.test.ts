import { expect, it } from "vitest";
import { attributionUtmCaptureCreateSchema as create } from "./attribution_utm_capture_prisma_repository";

const valid = {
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
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { bookingUrl: "http://booking.example" },
  { bookingUrl: "https://user@booking.example" },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
