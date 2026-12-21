import * as primary from "../../apps/web/app/api/v2/alcalen/frozen-v1-0-openapi-grpc-typed-client-sdks/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/sdk-v1/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F16",
  ["frozen-v1-0-openapi-grpc-typed-client-sdks", primary],
  ["sdk-v1", alias],
  {
    sdkLanguage: "typescript",
    apiVersion: "1.0.0",
    protocol: "dual",
    schemaSpecId: "alcalen-core-v1",
    schemaRevision: "v1.0.0-frozen",
    breakingChangesCount: 0,
    apiKeyScopes: ["bookings:write", "bookings:read", "bookings:read"],
    gatewayOverheadMs: 9.5,
    codegenNodes: ["openapi", "proto", "ts-sdk"],
    codegenEdges: [
      { from: "openapi", to: "ts-sdk" },
      { from: "proto", to: "ts-sdk" },
    ],
  },
  {
    invalid: [
      [{ apiVersion: "2.0.0" }, 400],
      [{ protocol: "unknown" }, 400],
    ],
  }
);
