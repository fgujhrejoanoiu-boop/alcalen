import { expect, it } from "vitest";
import { r01PdfExportCreateSchema as create } from "./r01_pdf_export_prisma_repository";

const valid = {
  reportId: "rpt-q4-2026",
  templateId: "tpl-executive-summary",
  templateVersion: "v1.2.0",
  brandHexColor: "#1a2b3c",
  pdfConformance: "PDF/A-2b",
  pageSize: "A4",
  locale: "en-US",
  templateNodes: [
    { id: "n-footer", kind: "footer", content: "Confidential", order: 2 },
    { id: "n-header", kind: "header", content: "Q4 Financial Report", order: 0 },
    { id: "n-table", kind: "table", content: "Revenue: $1.2M", order: 1 },
  ],
  renderLatencyMs: 320,
  pipelineNodes: ["ast", "html", "pdfa"],
  pipelineEdges: [
    { from: "ast", to: "html" },
    { from: "html", to: "pdfa" },
  ],
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { templateNodes: [{ id: "n1", kind: "text", content: "<img src=x>", order: 1 }] },
  {
    templateNodes: [
      { id: "n1", kind: "text", content: "one", order: 1 },
      { id: "n1", kind: "text", content: "two", order: 2 },
    ],
  },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
