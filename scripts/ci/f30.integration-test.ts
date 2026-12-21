import * as primary from "../../apps/web/app/api/v2/alcalen/neural-ocr/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/r34-neural-ocr-r43-attachment-ingestion/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F30",
  ["neural-ocr", primary],
  ["r34-neural-ocr-r43-attachment-ingestion", alias],
  {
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
  },
  {
    invalid: [
      [{ pageCount: 201 }, 400],
      [{ mimeType: "image/png" }, 400],
      [{ attachmentName: "../untrusted.pdf" }, 400],
    ],
  }
);
