import * as primary from "../../apps/web/app/api/v2/alcalen/sso-saml-oidc-scim-immutable-audit-log/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/sso-scim-audit/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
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
  }
);
