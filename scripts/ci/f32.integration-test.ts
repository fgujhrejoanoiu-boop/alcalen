import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/plugin-runtime/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/sandboxed-plugin-marketplace-hook-runtime/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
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
  },
  {
    "recomputes coldStartMs compliance without accepting unauthorized outcomes": async ({
      create,
      patch,
    }) => {
      const row = await create();

      const passing = await patch(row, { coldStartMs: 19 });
      expect(JSON.parse(passing.payloadJson).slaCompliant).toBe(true);
      const breached = await patch(passing, { coldStartMs: 20 });
      expect(JSON.parse(breached.payloadJson).slaCompliant).toBe(false);
      const suspended = await patch(breached, { status: "SUSPENDED" });
      expect(JSON.parse(suspended.payloadJson)).toMatchObject({
        hookExecutionAllowed: false,
        hookSignature: null,
        grantedCapabilities: [],
      });
      await patch(suspended, { status: "ACTIVE" }, 409);
      const closed = await patch(suspended, { status: "REVOKED" });
      await patch(closed, { status: "ACTIVE" }, 409);
    },
  }
);
