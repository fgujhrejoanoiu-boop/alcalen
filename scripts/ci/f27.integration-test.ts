import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/sso-saml-oidc-scim-immutable-audit-log/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/sso-scim-audit/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F27",
  ["sso-saml-oidc-scim-immutable-audit-log", primary],
  ["sso-scim-audit", alias],
  {
    protocol: "saml2",
    issuerUrl: "https://idp.acme.example/saml/metadata",
    scimDirectoryId: "scim-okta-prod",
    groupMappings: [{ externalGroupId: "grp-eng", rebacRelation: "admin", memberIds: ["u-alice", "u-bob"] }],
    propagationLatencyMs: 22,
  },
  {
    invalid: [
      [{ issuerUrl: "https://localhost/metadata" }, 400],
      [{ issuerUrl: "https://admin@auth.example/metadata" }, 400],
      [{ groupMappings: [{ externalGroupId: "g", rebacRelation: "member", memberIds: ["u", " u"] }] }, 400],
    ],
  },
  {
    "enforces the measurement boundary before REVOKED and prevents reactivation": async ({
      create,
      patch,
    }) => {
      const row = await create();
      await patch(row, { status: "SYNCED" }, 400);
      const passing = await patch(row, { propagationLatencyMs: 49 });
      expect(JSON.parse(passing.payloadJson).slaCompliant).toBe(true);
      const breached = await patch(passing, { propagationLatencyMs: 50 });
      expect(JSON.parse(breached.payloadJson).slaCompliant).toBe(false);
      const closed = await patch(breached, { status: "REVOKED" });
      expect(JSON.parse(closed.payloadJson)).toMatchObject({
        rebacTupleCount: 0,
        rebacTuples: [],
        issuerAttestation: null,
      });
      await patch(closed, { status: "ACTIVE" }, 409);
    },
  }
);
