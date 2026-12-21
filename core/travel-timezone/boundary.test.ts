import { expect, it } from "vitest";
import { travelTimezoneOverrideCreateSchema as create } from "./multi_timezone_travel_geo_override_prisma_repository";

const valid = {
  hostUserId: "host-tokyo-01",
  homeTimezone: "America/New_York",
  travelTimezone: "Asia/Tokyo",
  tripStartIso: "2027-03-01T09:00:00.000Z",
  tripEndIso: "2027-03-05T17:00:00.000Z",
  geoCountryCode: "JP",
  autoRevertEnabled: true,
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { tripEndIso: "2027-02-28T00:00:00Z" },
  { homeTimezone: "Mars/Orbit" },
  { workingHoursStart: "25:15" },
  { workingHoursEnd: "01:75" },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
