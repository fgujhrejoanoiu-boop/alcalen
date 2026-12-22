import { expect } from "vitest";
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
