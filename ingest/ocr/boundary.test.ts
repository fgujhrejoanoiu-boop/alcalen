import { expect, it } from "vitest";
import { r34NeuralOcrCreateSchema as create } from "./r34_neural_ocr_prisma_repository";

const valid = {
  documentId: "doc-inv-2026-01",
  attachmentName: "invoice-2026-01.pdf",
  mimeType: "application/pdf",
  pageCount: 3,
  confidenceScore: 0.94,
  hasComplexTables: false,
  wordBoxes: [{ text: "TOTAL", x: 0.12345, y: 0.78901, w: 0.2, h: 0.04, confidence: 0.98 }],
  markdownTables: ["| Item | Amount |\n| --- | --- |\n| Hosting | $120 |"],
  msPerPage: 142,
  contentBase64: "JVBERi0xLjcK",
  ingestNodes: ["upload", "ocr", "index"],
  ingestEdges: [
    { from: "upload", to: "ocr" },
    { from: "ocr", to: "index" },
  ],
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { pageCount: 201 },
  { mimeType: "image/png" },
  { attachmentName: "../untrusted.pdf" },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
