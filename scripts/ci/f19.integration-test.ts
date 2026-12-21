import * as primary from "../../apps/web/app/api/v2/alcalen/onboarding-importer/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/zero-friction-importer-interactive-templates/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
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
  }
);
