import * as primary from "../../apps/web/app/api/v2/alcalen/weighted-capacity-aware-round-robin/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/weighted-round-robin/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F43",
  ["weighted-capacity-aware-round-robin", primary],
  ["weighted-round-robin", alias],
  {
    queueName: "na-enterprise-inbound",
    isolationLevel: "serializable",
    doubleBookingCount: 0,
    reps: [
      { repId: "ae-1", weight: 2, activeLoad: 6, maxCapacity: 10, rampFactor: 1 },
      { repId: "ae-2", weight: 1.5, activeLoad: 2, maxCapacity: 10, rampFactor: 1 },
    ],
  },
  {
    invalid: [
      [
        {
          reps: [
            { repId: "a", weight: 1, activeLoad: 1, maxCapacity: 2 },
            { repId: " a", weight: 1, activeLoad: 0, maxCapacity: 2 },
          ],
        },
        400,
      ],
      [{ reps: [] }, 400],
    ],
  }
);
