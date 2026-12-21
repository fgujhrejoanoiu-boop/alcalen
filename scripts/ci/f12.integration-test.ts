import { createHash } from "node:crypto";
import { vi } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/mcp-gateway/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/typed-mcp-server-tool-schema-contract/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F12",
  ["mcp-gateway", primary],
  ["typed-mcp-server-tool-schema-contract", alias],
  {
    serverId: "mcp-calendar-01",
    toolName: "reschedule_booking",
    toolVersion: "2.1.0",
    toolSchema: {
      type: "object",
      required: ["bookingId", "notifyHost"],
      properties: {
        bookingId: { type: "string", description: "Booking UUID" },
        notifyHost: { type: "boolean", description: "Send host notification" },
        delayMinutes: { type: "number", description: "Optional reschedule offset" },
      },
      additionalProperties: false,
    },
    arguments: { bookingId: "bk-42", notifyHost: true, delayMinutes: 30 },
    capabilityToken: "r22-capability-secret-token-alpha-001",
    requiredScope: "mcp:bookings:write",
    grantedScopes: ["mcp:bookings:write"],
    riskTier: "high",
  },
  {
    configure(tenantId, _foreign, data) {
      const digest = (value: string) => createHash("sha256").update(value).digest("hex");
      vi.stubEnv(
        "ALCALEN_MCP_GRANTS",
        JSON.stringify([
          {
            tenantId,
            actorId: "test-operator",
            serverId: data.serverId,
            toolName: data.toolName,
            toolVersion: data.toolVersion,
            tokenHash: digest(String(data.capabilityToken)),
            riskTier: data.riskTier,
            scope: data.requiredScope,
            schemaHash: digest(JSON.stringify(data.toolSchema)),
            expiresAt: new Date(Date.now() + 60000).toISOString(),
          },
        ])
      );
    },
    invalid: [
      [{ capabilityToken: "fake-self-asserted-token", grantedScopes: ["mcp:*"] }, 403],
      [{ riskTier: "low" }, 403],
      [{ arguments: { bookingId: { secret: 1 }, notifyHost: true } }, 400],
    ],
    excluded: ["r22-capability-secret-token-alpha-001", "bk-42"],
  }
);
