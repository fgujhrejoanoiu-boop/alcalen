import { expect, it } from "vitest";
import {
  fuseBm25AndVectorRrf as fuse,
  r24HybridSearchCreateSchema,
} from "./r24_hybrid_search_prisma_repository";

const docs = ["b", "a", "c"].map((docId) => ({ docId, bm25Score: 10, vectorScore: 0.5, tenantTag: "t" }));
it.each([false, true])("uses deterministic order on ties with degraded=%s", (mode) => {
  const result = fuse(docs, 60, mode);
  expect(result.map((d) => d.docId)).toEqual(["a", "b", "c"]);
  expect(fuse(docs.slice().reverse(), 60, mode)).toEqual(result);
});
it("rejects duplicate documents in the same tenant", () => {
  expect(
    r24HybridSearchCreateSchema.safeParse({
      indexName: "index",
      queryText: "q",
      candidates: [docs[0], docs[0]],
    }).success
  ).toBe(false);
});
