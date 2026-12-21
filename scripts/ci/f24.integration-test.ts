import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/pdf-export/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/r01-deterministic-pdf-branded-report-export/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F24",
  ["pdf-export", primary],
  ["r01-deterministic-pdf-branded-report-export", alias],
  {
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
  },
  {
    invalid: [
      [{ templateNodes: [{ id: "n1", kind: "text", content: "<img src=x>", order: 1 }] }, 400],
      [
        {
          templateNodes: [
            { id: "n1", kind: "text", content: "one", order: 1 },
            { id: "n1", kind: "text", content: "two", order: 2 },
          ],
        },
        400,
      ],
    ],
  },
  {
    "prevents reactivation after ARCHIVED": async ({ create, patch }) => {
      const row = await create();
      await patch(row, { status: "COMPLETED" }, 400);
      await patch(row, { brandHexColor: "#000000" }, 400);
      await patch(row, { includeWatermark: false }, 400);
      const closed = await patch(row, { status: "ARCHIVED" });
      expect(closed.status).toBe("ARCHIVED");
      expect(JSON.parse(closed.payloadJson)).toMatchObject({
        canonicalHtml: null,
        contentAddressableUri: null,
        pdfContentDigest: null,
      });
      await patch(closed, { status: "QUEUED" }, 409);
    },
  }
);
