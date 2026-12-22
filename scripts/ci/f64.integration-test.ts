import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/ai-dossier-brief/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/pre-meeting-ai-dossier-r26-brief/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F64",
  ["ai-dossier-brief", primary],
  ["pre-meeting-ai-dossier-r26-brief", alias],
  {
    bookingId: "bk_r26_9001",
    hostUserId: "usr_exec_42",
    accountDomain: "northstar.example",
    enrichmentSources: ["crm", "linkedin_public", "billing"],
    leadTimeMinutes: 45,
    dlpRedactionEnabled: true,
    generationLatencyMs: 650,
  },
  {
    invalid: [
      [{ dlpRedactionEnabled: false }, 400],
      [{ accountDomain: "private@company.example" }, 400],
      [{ enrichmentSources: ["unapproved"] }, 400],
    ],
  },
  {
    "enforces the measurement boundary before STALE and prevents reactivation": async ({ create, patch }) => {
      const row = await create();
      await patch(row, { status: "DELIVERED" }, 400);
      const passing = await patch(row, { generationLatencyMs: 2000 });
      expect(JSON.parse(passing.payloadJson).slaCompliant).toBe(true);
      const breached = await patch(passing, { generationLatencyMs: 2001 });
      expect(JSON.parse(breached.payloadJson).slaCompliant).toBe(false);
      const closed = await patch(breached, { status: "STALE" });
      expect(JSON.parse(closed.payloadJson)).toMatchObject({
        hostUserId: null,
        accountDomain: null,
        enrichmentSources: [],
        r26BriefSignature: null,
        dossierDigest: null,
        talkingPointCount: 0,
      });
      await patch(closed, { status: "ACTIVE" }, 409);
    },
  }
);
