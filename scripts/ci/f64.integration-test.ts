import * as primary from "../../apps/web/app/api/v2/alcalen/ai-dossier-brief/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/pre-meeting-ai-dossier-r26-brief/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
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
  }
);
