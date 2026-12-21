import { expect, it } from "vitest";
import { emailEdgeNegotiatorCreateSchema as create } from "./email_edge_negotiator_prisma_repository";

const valid = {
  threadId: "thr_acme_101",
  senderEmail: "prospect@acme.example",
  locale: "de-DE",
  dkimVerified: true,
  spfVerified: true,
  detectedTimezone: "Europe/Berlin",
  proposedSlots: ["2026-12-21T10:00:00Z", "2026-12-21T14:00:00Z"],
  responseLatencyMs: 3900,
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { detectedTimezone: "Invalid/Here" },
  { proposedSlots: ["tomorrow"] },
  { proposedSlots: ["2028-01-01T01:00:00Z", "2028-01-01T01:00:00.000Z"] },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
