import { expect, it } from "vitest";
import { ssoScimAuditCreateSchema as create } from "./sso_scim_audit_prisma_repository";

const valid = {
  protocol: "saml2",
  issuerUrl: "https://idp.acme.example/saml/metadata",
  scimDirectoryId: "scim-okta-prod",
  groupMappings: [{ externalGroupId: "grp-eng", rebacRelation: "admin", memberIds: ["u-alice", "u-bob"] }],
  propagationLatencyMs: 22,
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { issuerUrl: "https://localhost/metadata" },
  { issuerUrl: "https://admin@auth.example/metadata" },
  { groupMappings: [{ externalGroupId: "g", rebacRelation: "member", memberIds: ["u", " u"] }] },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
