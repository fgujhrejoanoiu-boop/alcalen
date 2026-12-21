import * as primary from "../../apps/web/app/api/v2/alcalen/email-edge-negotiator/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/r25-email-edge-negotiator-ai-concierge/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F51",
  ["email-edge-negotiator", primary],
  ["r25-email-edge-negotiator-ai-concierge", alias],
  {
    threadId: "thr_acme_101",
    senderEmail: "prospect@acme.example",
    locale: "de-DE",
    dkimVerified: true,
    spfVerified: true,
    detectedTimezone: "Europe/Berlin",
    proposedSlots: ["2026-12-21T10:00:00Z", "2026-12-21T14:00:00Z"],
    responseLatencyMs: 3900,
  },
  {
    invalid: [
      [{ detectedTimezone: "Invalid/Here" }, 400],
      [{ proposedSlots: ["tomorrow"] }, 400],
      [{ proposedSlots: ["2028-01-01T01:00:00Z", "2028-01-01T01:00:00.000Z"] }, 400],
    ],
  }
);
