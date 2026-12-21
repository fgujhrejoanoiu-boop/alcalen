import * as primary from "../../apps/web/app/api/v2/alcalen/recurring-package-credits/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/recurring-series-package-credits/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F57",
  ["recurring-package-credits", primary],
  ["recurring-series-package-credits", alias],
  {
    packageId: "pkg_coaching_12",
    clientId: "cli_acme_01",
    totalCredits: 12,
    redeemedCredits: 2,
    requestedSessions: 4,
    rrule: "FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4",
    ianaTimezone: "America/Los_Angeles",
    expiresAtIso: "2027-12-31T23:59:59Z",
    r20InvoiceRef: "r20_inv_9001",
    r26ContactId: "r26_contact_42",
  },
  {
    invalid: [
      [{ rrule: "FREQ=DAILY;COUNT=3" }, 400],
      [{ redeemedCredits: 13 }, 400],
      [{ ianaTimezone: "Unknown/Central" }, 400],
    ],
  }
);
