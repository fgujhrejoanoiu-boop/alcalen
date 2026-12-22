import { expect, it } from "vitest";
import {
  travelTimezoneOverrideCreateSchema as create,
  projectAvailability,
} from "./multi_timezone_travel_geo_override_prisma_repository";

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

it("distinguishes repeated wall times by offset and preserves the UTC instants", () => {
  const availabilityInstants = ["2027-11-07T05:30:00Z", "2027-11-07T06:30:00Z", "2027-11-07T07:00:00Z"];
  const input = create.parse({
    ...valid,
    travelTimezone: "America/New_York",
    tripStartIso: "2027-11-06T00:00:00Z",
    tripEndIso: "2027-11-08T00:00:00Z",
    workingHoursStart: "22:00",
    workingHoursEnd: "02:00",
    availabilityInstants,
  });
  const result = projectAvailability(input);
  expect(result.map((r) => r.instant)).toEqual(availabilityInstants);
  expect(result.map((r) => [r.localTime, r.offsetMinutes, r.inWorkingHours])).toEqual([
    ["01:30", -240, true],
    ["01:30", -300, true],
    ["02:00", -300, false],
  ]);
});
it("uses the trip zone only inside the half-open travel interval", () => {
  const input = create.parse({ ...valid, availabilityInstants: [valid.tripStartIso, valid.tripEndIso] });
  expect(projectAvailability(input).map((r) => r.zone)).toEqual(["Asia/Tokyo", "America/New_York"]);
});
