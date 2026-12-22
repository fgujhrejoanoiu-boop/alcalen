import { expect } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import * as primary from "../../apps/web/app/api/v2/alcalen/autonomous-agent-v2/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/self-optimizing-autonomous-domain-agent-v2/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F35",
  ["autonomous-agent-v2", primary],
  ["self-optimizing-autonomous-domain-agent-v2", alias],
  {
    goalPrompt: "Optimize Q4 EMEA panel interview scheduling utilization",
    maxSteps: 6,
    tokenBudget: 12000,
    steps: [
      { stepId: "s1", phase: "plan", toolName: "availability_scan", estimatedTokens: 1400 },
      { stepId: "s2", phase: "act", toolName: "panel_rebalance", estimatedTokens: 1800 },
      { stepId: "s3", phase: "verify", toolName: "sla_check", estimatedTokens: 600 },
    ],
    sandboxSpinUpMs: 740,
  },
  {
    invalid: [
      [{ tokenBudget: 500 }, 422],
      [{ maxSteps: 1 }, 422],
    ],
    excluded: ["Optimize Q4 EMEA"],
  },
  {
    "binds one independent review to the original private goal, version and steps": async ({
      create,
      tenantId,
      secret,
      patch,
      read,
    }) => {
      const goalPrompt = "Only move the two onsite meetings";
      const row = await create({ goalPrompt });
      const submit = (sub: string, goal = goalPrompt, role: "operator" | "admin" = "admin") =>
        alias.PATCH(
          new Request(
            "https://calendar.example.invalid/api/v2/alcalen/self-optimizing-autonomous-domain-agent-v2",
            {
              method: "PATCH",
              headers: {
                "content-type": "application/json",
                authorization: "Bearer " + issueAlcalenBearerToken({ tenantId, sub, roles: [role] }, secret),
              },
              body: JSON.stringify({
                id: row.id,
                expectedVersion: row.version,
                review: { decision: "APPROVE", goalPrompt: goal },
              }),
            }
          )
        );
      await patch(row, { decision: "APPROVE" }, 400);
      await patch(row, { status: "ACTIVE", review: { decision: "APPROVE", goalPrompt } }, 400);
      expect((await submit("test-operator")).status).toBe(403);
      expect((await submit("other", goalPrompt, "operator")).status).toBe(403);
      expect((await submit("other", "Move all meetings")).status).toBe(409);
      const replies = await Promise.all([submit("admin-1"), submit("admin-2")]);
      expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
      const saved = await read(row.id);
      expect(saved.payloadJson).not.toContain(goalPrompt);
      expect(JSON.parse(saved.payloadJson)).toMatchObject({
        reviewedBy: replies[0].status === 200 ? "admin-1" : "admin-2",
        decisionProof: expect.stringMatching(/^[a-f0-9]{64}$/),
        executionState: "APPROVED_PENDING_DISPATCH",
        executedSteps: 0,
        consumedTokens: 0,
      });
      await patch(saved, { status: "ACTIVE" }, 409);
      const stopped = await patch(saved, { status: "BUDGET_HALTED" });
      expect(JSON.parse(stopped.payloadJson)).toMatchObject({
        decision: null,
        decisionProof: null,
        executionTraceDigest: null,
      });
    },
    "makes independent rejection terminal": async ({ create, tenantId, secret, patch, read }) => {
      const goalPrompt = "Reject this private proposal";
      const row = await create({ goalPrompt });
      const result = await primary.PATCH(
        new Request("https://calendar.example.invalid/api/v2/alcalen/autonomous-agent-v2", {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            authorization:
              "Bearer " +
              issueAlcalenBearerToken({ tenantId, sub: "another-admin", roles: ["admin"] }, secret),
          },
          body: JSON.stringify({
            id: row.id,
            expectedVersion: row.version,
            review: { decision: "REJECT", goalPrompt },
          }),
        })
      );
      expect(result.status).toBe(200);
      const saved = await read(row.id);
      expect(JSON.parse(saved.payloadJson).executionState).toBe("REJECTED");
      await patch(saved, { status: "ACTIVE" }, 409);
    },
    "invalidates an execution trace at a budget stop": async ({ create, patch }) => {
      const row = await create();
      const stopped = await patch(row, { status: "BUDGET_HALTED", sandboxSpinUpMs: 1500 });
      expect(JSON.parse(stopped.payloadJson)).toMatchObject({
        executionState: "BUDGET_HALTED",
        withinBounds: false,
        executionTraceDigest: null,
        slaCompliant: false,
      });
      await patch(stopped, { status: "ACTIVE" }, 409);
    },
  }
);
