import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/onboarding-importer/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/zero-friction-importer-interactive-templates/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F19",
  ["onboarding-importer", primary],
  ["zero-friction-importer-interactive-templates", alias],
  {
    workspaceSlug: "acme-scheduling",
    sourceProvider: "calendly",
    stage: "IMPORT",
    completedSteps: ["connect_provider", "select_templates"],
    totalSteps: 4,
    lcpMs: 920,
    importedTemplates: [
      { externalId: "cal-101", title: "30m Discovery Call", durationMinutes: 30, category: "sales" },
      { externalId: "cal-102", title: "Clinical Intake Visit", durationMinutes: 45, category: "clinical" },
    ],
    workflowNodes: ["discover", "import", "preview", "activate"],
    workflowEdges: [
      { from: "discover", to: "import" },
      { from: "import", to: "preview" },
      { from: "preview", to: "activate" },
    ],
  },
  {
    invalid: [
      [{ timezone: "Fake/Invalid" }, 400],
      [{ completedSteps: ["x", "x"] }, 400],
    ],
  },
  {
    "refuses dropped and repeated checkpoints, regression and premature completion": async ({
      create,
      patch,
    }) => {
      const saved = await create();
      await patch(saved, { completedSteps: ["connect_provider"] }, 409);
      await patch(saved, { completedSteps: ["x", " x "] }, 400);
      await patch(saved, { stage: "DISCOVER" }, 409);
      await patch(saved, { status: "COMPLETED" }, 409);
      const done = await patch(saved, {
        status: "COMPLETED",
        stage: "ACTIVATED",
        completedSteps: ["connect_provider", "select_templates", "preview", "activate"],
      });
      expect(JSON.parse(done.payloadJson)).toMatchObject({ completionPercent: 100, stage: "ACTIVATED" });
      await patch(done, { status: "ACTIVE" }, 409);
    },
  }
);
