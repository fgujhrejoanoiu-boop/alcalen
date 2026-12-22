import { expect } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import * as primary from "../../apps/web/app/api/v2/alcalen/autonomous-natural-language-ai-execution/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/autonomous-nl-execution/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F80",
  ["autonomous-natural-language-ai-execution", primary],
  ["autonomous-nl-execution", alias],
  {
    personaRole: "revops_lead",
    naturalLanguageIntent:
      "Route enterprise leads (>200 seats) to senior AEs in matching timezone and sync to CRM",
    mcpTools: ["configure_routing_form", "assign_round_robin_pool", "sync_booking_to_crm"],
    respectCalendarBusy: true,
    noDoubleBookingLock: true,
    maxReschedulesPerBooking: 3,
    currentRescheduleCount: 0,
    hitlApproved: false,
  },
  {
    invalid: [
      [{ hitlApproved: true }, 400],
      [{ currentRescheduleCount: 3, mcpTools: ["exec_reschedule_workflow"] }, 400],
      [{ respectCalendarBusy: false }, 400],
    ],
    excluded: ["Route enterprise leads"],
  },
  {
    "binds approval to the exact private intent and separates supervisor and requester": async ({
      tenantId,
      create,
      patch,
      secret,
      read,
    }) => {
      const intent = "Move my customer review after the public holiday";
      const row = await create({ naturalLanguageIntent: intent });
      const pending = await patch(row, { status: "AWAITING_HITL" });
      const submit = (
        sub: string,
        content: string,
        role: "operator" | "admin" = "admin",
        decision = "APPROVE"
      ) =>
        alias.PATCH(
          new Request("https://calendar.example.invalid/api/v2/alcalen/autonomous-nl-execution", {
            method: "PATCH",
            headers: {
              "content-type": "application/json",
              authorization: "Bearer " + issueAlcalenBearerToken({ tenantId, sub, roles: [role] }, secret),
            },
            body: JSON.stringify({
              id: row.id,
              expectedVersion: pending.version,
              review: { decision, naturalLanguageIntent: content },
            }),
          })
        );
      expect((await submit("test-operator", intent)).status).toBe(403);
      expect((await submit("reviewer", intent, "operator")).status).toBe(403);
      expect((await submit("reviewer", "Entirely different plan")).status).toBe(409);
      const responses = await Promise.all([submit("reviewer-1", intent), submit("reviewer-2", intent)]);
      expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
      const saved = await read(row.id);
      expect(saved.payloadJson).not.toContain(intent);
      expect(JSON.parse(saved.payloadJson)).toMatchObject({
        requesterId: "test-operator",
        reviewedVersion: 2,
        reviewedBy: responses[0].status === 200 ? "reviewer-1" : "reviewer-2",
        decisionProof: expect.stringMatching(/^[0-9a-f]{64}$/),
        executionState: "APPROVED_PENDING_DISPATCH",
        hitlApproved: true,
      });
      await patch(saved, { status: "AWAITING_HITL" }, 409);
      const cancelled = await patch(saved, { status: "ROLLED_BACK" });
      expect(JSON.parse(cancelled.payloadJson)).toMatchObject({ hitlApproved: false, decisionProof: null });
    },
    "keeps rejected plans terminal": async ({ create, patch, secret, tenantId, read }) => {
      const intent = "Schedule a meeting with my three contacts";
      const pending = await patch(await create({ naturalLanguageIntent: intent }), {
        status: "AWAITING_HITL",
      });
      const rejected = await primary.PATCH(
        new Request(
          "https://calendar.example.invalid/api/v2/alcalen/autonomous-natural-language-ai-execution",
          {
            method: "PATCH",
            headers: {
              "content-type": "application/json",
              authorization:
                "Bearer " +
                issueAlcalenBearerToken({ tenantId, sub: "other-admin", roles: ["admin"] }, secret),
            },
            body: JSON.stringify({
              id: pending.id,
              expectedVersion: pending.version,
              review: { decision: "REJECT", naturalLanguageIntent: intent },
            }),
          }
        )
      );
      expect(rejected.status).toBe(200);
      const saved = await read(pending.id);
      expect(saved.status).toBe("REJECTED");
      await patch(saved, { status: "ACTIVE" }, 409);
    },
    "never converts an ordinary status change into a human decision": async ({ create, patch }) => {
      const row = await create();
      await patch(row, { hitlApproved: true }, 400);
      const pending = await patch(row, { status: "AWAITING_HITL" });
      await patch(pending, { status: "ACTIVE" }, 409);
      const closed = await patch(pending, { status: "ROLLED_BACK" });
      expect(JSON.parse(closed.payloadJson)).toMatchObject({
        executionState: "CANCELLED_BEFORE_EXECUTION",
        mcpTools: [],
        auditSignature: null,
        hitlApproved: false,
      });
      await patch(closed, { status: "AWAITING_HITL" }, 409);
    },
  }
);
