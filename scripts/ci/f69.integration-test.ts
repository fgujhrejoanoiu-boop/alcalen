import * as primary from "../../apps/web/app/api/v2/alcalen/agentic-scheduling-mcp/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/mcp-server-for-agentic-scheduling/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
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
  }
);
