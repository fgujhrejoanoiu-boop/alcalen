import * as primary from "../../apps/web/app/api/v2/alcalen/multi-timezone-travel-geo-override/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/travel-timezone-override/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F61",
  ["multi-timezone-travel-geo-override", primary],
  ["travel-timezone-override", alias],
  {
    hostUserId: "host-tokyo-01",
    homeTimezone: "America/New_York",
    travelTimezone: "Asia/Tokyo",
    tripStartIso: "2027-03-01T09:00:00.000Z",
    tripEndIso: "2027-03-05T17:00:00.000Z",
    geoCountryCode: "JP",
    autoRevertEnabled: true,
  },
  {
    invalid: [
      [{ tripEndIso: "2027-02-28T00:00:00Z" }, 400],
      [{ homeTimezone: "Mars/Orbit" }, 400],
      [{ workingHoursStart: "25:15" }, 400],
      [{ workingHoursEnd: "01:75" }, 400],
    ],
  }
);
