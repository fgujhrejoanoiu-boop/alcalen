import * as primary from "../../apps/web/app/api/v2/alcalen/two-way-google-outlook-caldav-mesh/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/two-way-mesh/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F08",
  ["two-way-google-outlook-caldav-mesh", primary],
  ["two-way-mesh", alias],
  {
    calendarProvider: "GOOGLE",
    externalCalendarId: "primary@workspace.example",
    syncCursor: "cursor-v1-abc",
    conflictStrategy: "LATEST_ETAG",
    syncNodes: ["google-in", "etag-merge", "caldav-out"],
    syncEdges: [
      { from: "google-in", to: "etag-merge" },
      { from: "etag-merge", to: "caldav-out" },
    ],
  },
  { invalid: [[{ syncCursor: "  " }, 400]], excluded: ["cursor-v1-abc"] }
);
