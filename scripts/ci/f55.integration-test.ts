import { expect, vi } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/hipaa-baa-zero-pii-calendar-masking/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/hipaa-zero-pii-masking/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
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
  },
  {
    "losing the grant hides the stored mask across both routes and blocks mutations": async ({
      create,
      send,
    }) => {
      const saved = await create();
      vi.stubEnv("ALCALEN_MASKING_GRANTS", "[]");
      const query = "?id=" + saved.id;
      expect((await send(["hipaa-zero-pii-masking", alias], "GET", undefined, query)).status).toBe(404);
      const list = await send(["hipaa-baa-zero-pii-calendar-masking", primary], "GET");
      expect((await list.json()).data).toEqual([]);
      const snapshot = await send(["hipaa-zero-pii-masking", alias], "GET", undefined, "?stream=sse");
      expect(snapshot.status).toBe(200);
      expect(await snapshot.text()).not.toContain(saved.id);
      expect(
        (
          await send(["hipaa-zero-pii-masking", alias], "PATCH", {
            id: saved.id,
            expectedVersion: 1,
            status: "ACTIVE",
          })
        ).status
      ).toBe(404);
      expect((await send(["hipaa-zero-pii-masking", alias], "DELETE", undefined, query)).status).toBe(404);
    },
    "refuses a forged archive lock and hides the encrypted record on revocation": async ({
      create,
      patch,
      send,
    }) => {
      const saved = await create();
      await patch(saved, { status: "LOCKED_WORM" }, 400);
      const endpoint = ["hipaa-zero-pii-masking", alias] as const;
      expect(
        (await send(endpoint, "PATCH", { id: saved.id, expectedVersion: 1, status: "REVOKED" })).status
      ).toBe(200);
      expect((await send(endpoint, "GET", undefined, "?id=" + saved.id)).status).toBe(404);
    },
  }
);
