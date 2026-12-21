import * as primary from "../../apps/web/app/api/v2/alcalen/full-i18n-rtl-regional-compliance-pack/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/i18n-compliance/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F33",
  ["full-i18n-rtl-regional-compliance-pack", primary],
  ["i18n-compliance", alias],
  {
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
  },
  {
    invalid: [
      [{ bundleId: "../path" }, 400],
      [{ locale: "fa_bad" }, 400],
      [{ icuMessages: { help: "   " } }, 400],
    ],
  }
);
