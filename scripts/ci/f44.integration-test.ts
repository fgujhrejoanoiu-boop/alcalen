import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/interview-loop-solver/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/multi-panel-interview-loop-dag-solver/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F44",
  ["interview-loop-solver", primary],
  ["multi-panel-interview-loop-dag-solver", alias],
  {
    requisitionId: "REQ-STAFF-ENG-2026",
    candidateRefHash: "cand_sha256_9981aa22cc44",
    panels: [
      { panelId: "p1", leadInterviewerId: "i1", shadowInterviewerId: "i2", durationMinutes: 45 },
      { panelId: "p2", leadInterviewerId: "i3", durationMinutes: 45 },
      { panelId: "p3", leadInterviewerId: "i4", durationMinutes: 60 },
    ],
    breakMinutesBetweenPanels: 15,
    candidatePiiTtlDays: 30,
    solveLatencyMs: 142,
  },
  {
    invalid: [
      [
        { panels: [{ panelId: "p", leadInterviewerId: "a", shadowInterviewerId: "a", durationMinutes: 15 }] },
        400,
      ],
      [
        {
          panels: [
            { panelId: "p", leadInterviewerId: "a", durationMinutes: 15 },
            { panelId: "p", leadInterviewerId: "b", durationMinutes: 30 },
          ],
        },
        400,
      ],
    ],
  },
  {
    "recomputes solveLatencyMs compliance without accepting unauthorized outcomes": async ({
      create,
      patch,
    }) => {
      const row = await create();
      await patch(row, { status: "SOLVED" }, 400);
      await patch(row, { status: "RELAXED_SUGGESTION" }, 400);
      const passing = await patch(row, { solveLatencyMs: 399 });
      expect(JSON.parse(passing.payloadJson).slaCompliant).toBe(true);
      const breached = await patch(passing, { solveLatencyMs: 400 });
      expect(JSON.parse(breached.payloadJson).slaCompliant).toBe(false);
    },
  }
);
