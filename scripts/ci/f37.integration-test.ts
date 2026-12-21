import { expect, vi } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/cross-org-federated-sharing-data-marketplace/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/federation-marketplace/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F37",
  ["cross-org-federated-sharing-data-marketplace", primary],
  ["federation-marketplace", alias],
  {
    partnerOrgId: "org-partner-meridian-eu",
    offeredCapabilities: ["telemetry.read", "calendar.freebusy", "schema.export"],
    requestedCapabilities: ["schema.export", "calendar.freebusy", "pii.raw"],
    negotiationLatencyMs: 22,
    fedNodes: ["origin-org", "gateway", "partner-org"],
    fedEdges: [
      { from: "origin-org", to: "gateway" },
      { from: "gateway", to: "partner-org" },
    ],
  },
  undefined,
  {
    "rejects negotiation without any shared grant": async ({ create, patch }) => {
      const row = await create();
      await patch(row, { status: "NEGOTIATED" }, 409);
    },
    "withdrawal removes results across endpoint aliases and prevents negotiation": async ({
      create,
      patch,
      send,
      tenantId,
    }) => {
      vi.stubEnv(
        "ALCALEN_PARTNER_GRANTS",
        JSON.stringify([
          {
            tenantId,
            partnerOrgId: "org-partner-meridian-eu",
            capabilities: ["calendar.freebusy"],
            expiresAt: new Date(Date.now() + 60000).toISOString(),
          },
        ])
      );
      const row = await create();
      const negotiated = await patch(row, { status: "NEGOTIATED", negotiationLatencyMs: 50 });
      const payload = JSON.parse(negotiated.payloadJson);
      expect(payload.slaCompliant).toBe(false);
      expect(payload.handshakeSignature).not.toBe(JSON.parse(row.payloadJson).handshakeSignature);
      expect(payload.negotiatedCapabilities).toEqual(["calendar.freebusy"]);
      vi.stubEnv("ALCALEN_PARTNER_GRANTS", "[]");
      const endpoint = ["federation-marketplace", alias] as const;
      expect((await send([endpoint[0], endpoint[1]], "GET", undefined, "?id=" + row.id)).status).toBe(404);
      const list = await send(["federation-marketplace", alias], "GET");
      expect(list.status).toBe(200);
      expect(await list.text()).not.toContain(row.id);
      const closed = await patch(negotiated, { status: "REVOKED" });
      expect(JSON.parse(closed.payloadJson)).toMatchObject({
        handshakeSignature: null,
        negotiatedCapabilities: [],
      });
      await patch(closed, { status: "ACTIVE" }, 409);
    },
  }
);
