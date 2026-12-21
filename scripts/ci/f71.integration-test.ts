import * as primary from "../../apps/web/app/api/v2/alcalen/data-residency/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/sovereign-regional-data-residency/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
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
  }
);
