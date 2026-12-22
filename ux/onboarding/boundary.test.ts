import { expect, it } from "vitest";
import {
  normalizeImportedTemplates,
  onboardingImporterCreateSchema as schema,
} from "./onboarding_importer_prisma_repository";

const tpl = { externalId: "one", title: "Chat", durationMinutes: 15 };
const payload = { workspaceSlug: "some-team", sourceProvider: "csv", importedTemplates: [tpl] };
it.each([
  { timezone: "Unknown/Foo" },
  { stage: "ACTIVATED" },
  { completedSteps: ["same", " same"] },
  { importedTemplates: [tpl, { ...tpl, externalId: " one " }] },
])("rejects invalid import %j", (v) => {
  expect(schema.safeParse({ ...payload, ...v }).success).toBe(false);
});
it("allocates safe slugs independently of input order", () => {
  const list = schema.parse({
    ...payload,
    timezone: "Europe/Paris",
    importedTemplates: [
      tpl,
      { ...tpl, externalId: "two" },
      { ...tpl, externalId: "three", title: "API" },
      { ...tpl, externalId: "../x", title: "世界" },
    ],
  }).importedTemplates;
  const result = normalizeImportedTemplates("csv", list);
  expect(result.map((x) => x.slug)).toEqual(["chat", "chat-2", "api-2", "template"]);
  expect(normalizeImportedTemplates("csv", list.reverse()).reverse()).toEqual(result);
});
