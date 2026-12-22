import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/agentic-scheduling-mcp/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/mcp-server-for-agentic-scheduling/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F69",
  ["agentic-scheduling-mcp", primary],
  ["mcp-server-for-agentic-scheduling", alias],
  {
    agentClientId: "agent-scheduler-01",
    mcpToolName: "create_booking",
    protocolVersion: "2025-03-26",
    capabilityScopes: ["calendar:read", "bookings:write"],
    humanApprovalRequired: false,
    dryRun: false,
    toolLatencyMs: 85,
  },
  {
    invalid: [
      [{ capabilityScopes: ["calendar:read"] }, 400],
      [{ capabilityScopes: ["*"] }, 400],
      [{ capabilityScopes: ["bookings:write", "bookings:write"] }, 400],
    ],
  },
  {
    "prevents reactivation after REVOKED": async ({ create, patch }) => {
      const row = await create();
      await patch(row, { humanApprovalRequired: false }, 400);
      const closed = await patch(row, { status: "REVOKED" });
      expect(closed.status).toBe("REVOKED");
      expect(JSON.parse(closed.payloadJson)).toMatchObject({
        capabilityScopes: [],
        humanApprovalRequired: true,
        executionMode: "REVOKED",
        mcpReceiptSignature: null,
      });
      await patch(closed, { status: "ACTIVE" }, 409);
    },
  }
);
