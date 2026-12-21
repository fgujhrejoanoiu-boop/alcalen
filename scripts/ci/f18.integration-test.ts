import { randomBytes } from "node:crypto";
import { expect, vi } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/e2ee-vault/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/r08-zero-knowledge-e2ee-sensitive-vault-mode/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F18",
  ["e2ee-vault", primary],
  ["r08-zero-knowledge-e2ee-sensitive-vault-mode", alias],
  {
    vaultScope: "clinical_notes",
    plaintextSecret: "Patient cardiology intake confidential token 98421",
    keyVersion: 2,
    rebacRelation: "owner",
  },
  {
    configure() {
      vi.stubEnv("ALCALEN_VAULT_KEY", randomBytes(32).toString("hex"));
    },
    excluded: ["Patient cardiology intake confidential token 98421"],
    invalid: [[{ keyVersion: 0 }, 400]],
  },
  {
    "prevents reactivation after REVOKED": async ({ create, patch }) => {
      const row = await create();
      await patch(row, { keyVersion: 2 }, 400);
      const closed = await patch(row, { status: "REVOKED" });
      expect(closed.status).toBe("REVOKED");
      expect(JSON.parse(closed.payloadJson)).toMatchObject({ envelope: null, rebacDecisionProof: null });
      await patch(closed, { status: "ACTIVE" }, 409);
    },
  }
);
