import { expect, it } from "vitest";
import { i18nComplianceCreateSchema as create } from "./i18n_compliance_prisma_repository";

const valid = {
  bundleId: "bundle-ar-sa-v1",
  locale: "ar-SA",
  complianceRegime: "DPDP",
  icuMessages: { "calendar.title": "جدول المواعيد", "consent.banner": "نحترم خصوصيتك" },
  gzippedBundleKb: 11.4,
  i18nNodes: ["base", "regional", "rtl-override"],
  i18nEdges: [
    { from: "base", to: "regional" },
    { from: "regional", to: "rtl-override" },
  ],
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { bundleId: "../path" },
  { locale: "fa_bad" },
  { icuMessages: { help: "   " } },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
