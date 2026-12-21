import * as primary from "../../apps/web/app/api/v2/alcalen/hybrid-search/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/r24-hybrid-lexical-vector-search-adapter/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F14",
  ["hybrid-search", primary],
  ["r24-hybrid-lexical-vector-search-adapter", alias],
  {
    indexName: "bookings_v2",
    queryText: "cardiology follow up",
    candidates: [
      { docId: "doc-a", bm25Score: 12.4, vectorScore: 0.91, tenantTag: "tenant-s1" },
      { docId: "doc-b", bm25Score: 4.1, vectorScore: 0.72, tenantTag: "tenant-s1" },
      { docId: "doc-evil", bm25Score: 99, vectorScore: 0.99, tenantTag: "tenant-other" },
    ],
  },
  {
    configure(tenant, _other, data) {
      data.candidates = [
        { docId: "allowed", tenantTag: tenant, bm25Score: 1, vectorScore: 1 },
        { docId: "foreign-denied", tenantTag: "other", bm25Score: 99, vectorScore: 1 },
        { docId: "untagged-denied", bm25Score: 95, vectorScore: 1 },
      ];
    },
    invalid: [[{ checkpointCursor: "forged" }, 400]],
    excluded: ["foreign-denied", "untagged-denied", "cardiology follow up"],
  }
);
