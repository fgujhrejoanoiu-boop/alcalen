import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/data-residency/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/sovereign-regional-data-residency/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F71",
  ["data-residency", primary],
  ["sovereign-regional-data-residency", alias],
  {
    jurisdiction: "EU_FRANKFURT",
    primaryDbClusterId: "pg-eu-frankfurt-01",
    kmsKeyArn: "arn:aws:kms:eu-central-1:123456789012:key/sovereign-eu-001",
    crossBorderReplicationBlocked: true,
    piiTokenizationEnabled: true,
    retentionDays: 730,
    complianceFrameworks: ["GDPR", "ISO27001"],
  },
  {
    invalid: [
      [{ jurisdiction: "IN_MUMBAI" }, 400],
      [{ kmsKeyArn: "not-an-arn" }, 400],
      [{ crossBorderReplicationBlocked: false }, 400],
      [{ piiTokenizationEnabled: false }, 400],
    ],
  },
  {
    "cannot assert a database migration, verify placement or relax the border policy": async ({
      create,
      patch,
    }) => {
      const row = await create();
      expect(JSON.parse(row.payloadJson)).toMatchObject({
        sovereigntyCompliant: false,
        placementVerified: false,
      });
      await patch(row, { status: "LOCKED" }, 400);
      await patch(row, { status: "MIGRATING" }, 400);
      await patch(row, { crossBorderReplicationBlocked: false }, 400);
    },
  }
);
