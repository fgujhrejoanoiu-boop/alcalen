import { vi } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/hipaa-baa-zero-pii-calendar-masking/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/hipaa-zero-pii-masking/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F55",
  ["hipaa-baa-zero-pii-calendar-masking", primary],
  ["hipaa-zero-pii-masking", alias],
  {
    bookingId: "bk_clinic_42",
    calendarProvider: "google",
    r33BaaAgreementId: "baa_2026_meridian",
    r22RebacScopeId: "r22_clinician_ward_a",
    r08VaultKeyId: "r08_vault_key_01",
    rawClinicalTitle: "John Smith - Oncology Intake",
    rawClinicalNotes: "Confidential biopsy discussion SSN-000-00-0000",
    staffRequestedMaskingEnabled: false,
  },
  {
    configure(tenantId) {
      vi.stubEnv(
        "ALCALEN_MASKING_GRANTS",
        JSON.stringify([
          {
            tenantId,
            actorId: "test-operator",
            baa: "baa_2026_meridian",
            scope: "r22_clinician_ward_a",
            vault: "r08_vault_key_01",
            expiresAt: new Date(Date.now() + 60000).toISOString(),
          },
        ])
      );
    },
    invalid: [
      [{ r33BaaAgreementId: "baa_fake" }, 403],
      [{ metadata: { notes: "private" } }, 400],
    ],
    excluded: ["John Smith", "Confidential biopsy discussion"],
  }
);
