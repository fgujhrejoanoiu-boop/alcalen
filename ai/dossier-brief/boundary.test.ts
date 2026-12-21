import { expect, it } from "vitest";
import { preMeetingAiDossierCreateSchema as create } from "./pre_meeting_ai_dossier_r26_brief_prisma_repository";

const valid = {
  bookingId: "bk_r26_9001",
  hostUserId: "usr_exec_42",
  accountDomain: "northstar.example",
  enrichmentSources: ["crm", "linkedin_public", "billing"],
  leadTimeMinutes: 45,
  dlpRedactionEnabled: true,
  generationLatencyMs: 650,
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { dlpRedactionEnabled: false },
  { accountDomain: "private@company.example" },
  { enrichmentSources: ["unapproved"] },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
