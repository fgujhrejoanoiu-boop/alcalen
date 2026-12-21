import { expect, it } from "vitest";
import { regionalDataResidencyCreateSchema as create } from "./sovereign_regional_data_residency_prisma_repository";

const valid = {
  jurisdiction: "EU_FRANKFURT",
  primaryDbClusterId: "pg-eu-frankfurt-01",
  kmsKeyArn: "arn:aws:kms:eu-central-1:123456789012:key/sovereign-eu-001",
  crossBorderReplicationBlocked: true,
  piiTokenizationEnabled: true,
  retentionDays: 730,
  complianceFrameworks: ["GDPR", "ISO27001"],
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { jurisdiction: "IN_MUMBAI" },
  { kmsKeyArn: "not-an-arn" },
  { crossBorderReplicationBlocked: false },
  { piiTokenizationEnabled: false },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
