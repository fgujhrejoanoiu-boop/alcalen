import * as primary from "../../apps/web/app/api/v2/alcalen/plugin-runtime/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/sandboxed-plugin-marketplace-hook-runtime/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F32",
  ["plugin-runtime", primary],
  ["sandboxed-plugin-marketplace-hook-runtime", alias],
  {
    extensionId: "ext-crm-enricher",
    versionSemver: "1.4.2",
    hookEvent: "booking.created",
    requestedCapabilities: ["bookings:read", "webhooks:emit"],
    memoryLimitMb: 64,
    coldStartMs: 12,
  },
  {
    invalid: [
      [{ versionSemver: "latest" }, 400],
      [{ requestedCapabilities: ["*:*"] }, 400],
      [{ requestedCapabilities: ["bookings:read", "bookings:read"] }, 400],
    ],
  }
);
