import { expect, vi } from "vitest";
import * as alias from "../../apps/web/app/api/v2/alcalen/hipaa-safe/route";
import * as primary from "../../apps/web/app/api/v2/alcalen/hipaa-safe-clinical-appointment-slots/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F05",
  ["hipaa-safe-clinical-appointment-slots", primary],
  ["hipaa-safe", alias],
  {
    clinicId: "clinic-west",
    clinicianId: "dr-patel",
    patientReference: "PATIENT-SSN-999-88-7777-JANE-DOE",
    slotStartIso: "2027-01-15T14:00:00.000Z",
    slotEndIso: "2027-01-15T14:30:00.000Z",
    baaVerified: true,
    phiMaskingLevel: "STRICT_ZERO_PHI",
  },
  {
    configure(tenant, foreign) {
      vi.stubEnv(
        "ALCALEN_CLINICAL_GRANTS",
        JSON.stringify(
          [tenant, foreign].map((tenantId) => ({
            tenantId,
            actorId: "test-operator",
            expiresAt: new Date(Date.now() + 60000).toISOString(),
          }))
        )
      );
    },
    invalid: [
      [{ baaVerified: false }, 403],
      [{ metadata: { patient: "hidden" } }, 400],
      [{ policyEdges: [{ from: "a", to: "b", notes: "hidden" }] }, 400],
    ],
    excluded: ["PATIENT-SSN-999-88-7777-JANE-DOE"],
  },
  {
    "revocation removes patient and scheduling details from persisted rows": async ({ create, patch }) => {
      const saved = await create();
      await patch(saved, { status: "LOCKED_CLINICAL" }, 400);
      const revoked = await patch(saved, { status: "REVOKED" });
      expect(JSON.parse(revoked.payloadJson)).toMatchObject({
        patientPseudonym: null,
        slotStartIso: null,
        slotEndIso: null,
        clinicianId: null,
        clinicId: null,
        baaVerified: false,
      });
      await patch(revoked, { status: "ACTIVE" }, 409);
    },
    "denies reads and changes after withdrawal of the agreement": async ({ create, send }) => {
      const saved = await create();
      vi.stubEnv("ALCALEN_CLINICAL_GRANTS", "[]");
      const endpoint = ["hipaa-safe", alias] as const;
      expect((await send(endpoint, "GET", undefined, "?id=" + saved.id)).status).toBe(403);
      expect(
        (await send(endpoint, "PATCH", { id: saved.id, status: "ACTIVE", expectedVersion: 1 })).status
      ).toBe(403);
    },
  }
);
