import { expect, it } from "vitest";
import { agenticSchedulingMcpCreateSchema as create } from "./mcp_server_agentic_scheduling_prisma_repository";

const valid = {
  agentClientId: "agent-scheduler-01",
  mcpToolName: "create_booking",
  protocolVersion: "2025-03-26",
  capabilityScopes: ["calendar:read", "bookings:write"],
  humanApprovalRequired: false,
  dryRun: false,
  toolLatencyMs: 85,
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { capabilityScopes: ["calendar:read"] },
  { capabilityScopes: ["*"] },
  { capabilityScopes: ["bookings:write", "bookings:write"] },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
