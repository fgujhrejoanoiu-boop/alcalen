import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/frozen-v1-0-openapi-grpc-typed-client-sdks/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/sdk-v1/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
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
  },
  {
    "rejects scope escalation and recomputes signatures when permissions narrow": async ({
      create,
      patch,
    }) => {
      const saved = await create();
      await patch(saved, { apiKeyScopes: ["billing:write"] }, 409);
      await patch(saved, { status: "FROZEN_COMPATIBLE", breakingChangesCount: 1 }, 409);
      const narrowed = await patch(saved, {
        apiKeyScopes: ["bookings:read"],
        breakingChangesCount: 1,
        gatewayOverheadMs: 100,
      });
      const data = JSON.parse(narrowed.payloadJson);
      expect(data).toMatchObject({
        apiKeyScopes: ["bookings:read"],
        gatewaySlaCompliant: false,
        compatibilityStatus: "BREAKING_REJECTED",
      });
      expect(data.schemaManifestDigest).not.toEqual(JSON.parse(saved.payloadJson).schemaManifestDigest);
      await patch(narrowed, { apiKeyScopes: ["bookings:write"] }, 409);
    },
    "removes grant evidence on revocation": async ({ create, patch }) => {
      const saved = await create();
      const retired = await patch(saved, { status: "REVOKED" });
      expect(JSON.parse(retired.payloadJson)).toMatchObject({
        schemaManifestDigest: null,
        apiKeyScopes: [],
        embed: null,
      });
      await patch(retired, { status: "ACTIVE" }, 409);
    },
  }
);
