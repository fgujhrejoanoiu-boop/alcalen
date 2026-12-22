import { createHash } from "node:crypto";
import { expect, vi } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import * as primary from "../../apps/web/app/api/v2/alcalen/mcp-gateway/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/typed-mcp-server-tool-schema-contract/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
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
  },
  {
    "denies self-approval and revoked capability before accepting an independent decision": async ({
      create,
      patch,
      tenantId,
      secret,
      read,
    }) => {
      const record = await create();
      await patch(record, { status: "APPROVED", approvalDecision: "APPROVE" }, 403);
      const review = async (id: string, role: "admin" | "operator", version = 1, bookingId = "bk-42") =>
        alias.PATCH(
          new Request("https://calendar.example.invalid/api/v2/alcalen/mcp-gateway", {
            method: "PATCH",
            headers: {
              "content-type": "application/json",
              authorization:
                "Bearer " + issueAlcalenBearerToken({ sub: id, tenantId, roles: [role] }, secret),
            },
            body: JSON.stringify({
              id: record.id,
              expectedVersion: version,
              status: "APPROVED",
              approvalDecision: "APPROVE",
              reviewedArguments: { notifyHost: true, delayMinutes: 30, bookingId },
            }),
          })
        );
      expect((await review("reviewer", "operator")).status).toBe(403);
      const active = runtimeEnv.ALCALEN_MCP_GRANTS;
      vi.stubEnv("ALCALEN_MCP_GRANTS", "[]");
      expect((await review("reviewer", "admin")).status).toBe(403);
      vi.stubEnv("ALCALEN_MCP_GRANTS", active);
      expect((await review("reviewer", "admin", 1, "different-booking")).status).toBe(409);
      const responses = await Promise.all([review("reviewer-a", "admin"), review("reviewer-b", "admin")]);
      expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
      const saved = await read(record.id);
      const winner = responses[0].status === 200 ? "reviewer-a" : "reviewer-b";
      expect(JSON.parse(saved.payloadJson)).toMatchObject({ approvalState: "APPROVED", reviewedBy: winner });
      expect(saved.payloadJson).not.toContain("bk-42");
      expect(JSON.parse(saved.payloadJson)).toMatchObject({
        reviewedVersion: 1,
        decisionProof: expect.stringMatching(/^[a-f0-9]{64}$/),
      });
      expect((await review("reviewer", "admin", 2)).status).toBe(409);
    },
  }
);
