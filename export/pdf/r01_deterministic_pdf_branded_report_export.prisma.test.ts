import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createR01PdfExportPrismaRouteHandlers,
  type R01PdfExportPrismaDeps,
} from "./r01_pdf_export_prisma_repository";

const SECRET = "alcalen-f24-pdf-export-signing-secret-2026-prod";
const BASE_URL = "https://app.alcalen.test/api/v2/alcalen/pdf-export";

function createPdfExportHarness() {
  const rows: AlcalenStateRow[] = [];
  const ledger: AlcalenUsageLedgerRow[] = [];

  const delegate = {
    async create({ data }: { data: Omit<AlcalenStateRow, "deletedAt" | "createdAt" | "updatedAt"> }) {
      const row: AlcalenStateRow = { ...data, deletedAt: null, createdAt: new Date(), updatedAt: new Date() };
      rows.push(row);
      return row;
    },
    async upsert({
      where,
      create,
      update,
    }: {
      where: { tenantId_idempotencyKey: { tenantId: string; idempotencyKey: string } };
      create: Omit<AlcalenStateRow, "deletedAt" | "createdAt" | "updatedAt">;
      update: Partial<AlcalenStateRow>;
    }) {
      const idx = rows.findIndex(
        (r) =>
          r.tenantId === where.tenantId_idempotencyKey.tenantId &&
          r.idempotencyKey === where.tenantId_idempotencyKey.idempotencyKey
      );
      if (idx >= 0) {
        const cur = rows[idx];
        rows[idx] = {
          ...cur,
          status: update.status ?? cur.status,
          version: update.version ?? cur.version,
          payloadJson: update.payloadJson ?? cur.payloadJson,
          auditChecksum: update.auditChecksum ?? cur.auditChecksum,
          deletedAt: update.deletedAt !== undefined ? update.deletedAt : cur.deletedAt,
          updatedAt: new Date(),
        };
        return rows[idx];
      }
      const row: AlcalenStateRow = {
        ...create,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      rows.push(row);
      return row;
    },
    async findFirst({
      where,
    }: {
      where: { id?: string; tenantId: string; idempotencyKey?: string; deletedAt?: null };
    }) {
      return (
        rows.find(
          (r) =>
            r.tenantId === where.tenantId &&
            (where.id === undefined || r.id === where.id) &&
            (where.idempotencyKey === undefined || r.idempotencyKey === where.idempotencyKey) &&
            (where.deletedAt !== null || r.deletedAt === null)
        ) ?? null
      );
    },
    async findUnique({
      where,
    }: {
      where: { id: string } | { tenantId_idempotencyKey: { tenantId: string; idempotencyKey: string } };
    }) {
      if ("id" in where) {
        return rows.find((r) => r.id === where.id) ?? null;
      }
      return (
        rows.find(
          (r) =>
            r.tenantId === where.tenantId_idempotencyKey.tenantId &&
            r.idempotencyKey === where.tenantId_idempotencyKey.idempotencyKey
        ) ?? null
      );
    },
    async findMany({ where }: { where: { tenantId: string; status?: string; deletedAt?: null } }) {
      return rows.filter(
        (r) =>
          r.tenantId === where.tenantId &&
          (where.status === undefined || r.status === where.status) &&
          (where.deletedAt !== null || r.deletedAt === null)
      );
    },
    async updateMany({
      where,
      data,
    }: {
      where: { id: string; tenantId: string; version?: number; deletedAt?: null };
      data: Partial<AlcalenStateRow>;
    }) {
      let count = 0;
      for (const r of rows) {
        if (
          r.id === where.id &&
          r.tenantId === where.tenantId &&
          (where.version === undefined || r.version === where.version) &&
          (where.deletedAt !== null || r.deletedAt === null)
        ) {
          Object.assign(r, data, { updatedAt: new Date() });
          count += 1;
        }
      }
      return { count };
    },
    async deleteMany({ where }: { where: { id?: string; tenantId: string } }) {
      const before = rows.length;
      const keep = rows.filter(
        (r) => !(r.tenantId === where.tenantId && (where.id === undefined || r.id === where.id))
      );
      rows.length = 0;
      rows.push(...keep);
      return { count: before - keep.length };
    },
  };

  const prisma = {
    alcalenDocumentExportJobF24: delegate,
    alcalenUsageLedger: {
      async create({ data }: { data: Omit<AlcalenUsageLedgerRow, "createdAt"> }) {
        const entry: AlcalenUsageLedgerRow = { ...data, createdAt: new Date() };
        ledger.push(entry);
        return entry;
      },
      async findMany({ where }: { where: { tenantId: string } }) {
        return ledger.filter((e) => e.tenantId === where.tenantId);
      },
    },
    apiKey: {
      async findUnique() {
        return null;
      },
    },
    session: {
      async findUnique() {
        return null;
      },
    },
    membership: {
      async findFirst() {
        return null;
      },
    },
  };

  const deps: R01PdfExportPrismaDeps = {
    prisma,
    resolveAuth: createDbAlcalenAuthResolver({ prisma, signingSecret: SECRET }),
    signingSecret: SECRET,
  };
  return { handlers: createR01PdfExportPrismaRouteHandlers(deps), ledger };
}

function bearer(tenantId: string, roles: ("admin" | "operator" | "auditor")[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  const token = issueAlcalenBearerToken(
    { sub: `usr-f24-${tenantId}`, tenantId, roles, iat: nowSec, exp: nowSec + 3600 },
    SECRET
  );
  return { authorization: `Bearer ${token}` };
}

describe("R18-F24 R01 Deterministic PDF & Branded Report Export Prisma Route Suite", () => {
  it("runs POST/GET/PATCH/DELETE lifecycle with deterministic SHA-256 PDF/A-2b digest, <900ms SLA, 409 lock, and ledger", async () => {
    const { handlers, ledger } = createPdfExportHarness();

    const baseNodes = [
      { id: "n-footer", kind: "footer", content: "Confidential", order: 2 },
      { id: "n-header", kind: "header", content: "Q4 Financial Report", order: 0 },
      { id: "n-table", kind: "table", content: "Revenue: $1.2M", order: 1 },
    ];

    const createRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-pdf-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f24-idem-pdf-1",
        },
        body: JSON.stringify({
          reportId: "rpt-q4-2026",
          templateId: "tpl-executive-summary",
          templateVersion: "v1.2.0",
          brandHexColor: "#1a2b3c",
          pdfConformance: "PDF/A-2b",
          pageSize: "A4",
          locale: "en-US",
          templateNodes: baseNodes,
          renderLatencyMs: 320,
          pipelineNodes: ["ast", "html", "pdfa"],
          pipelineEdges: [
            { from: "ast", to: "html" },
            { from: "html", to: "pdfa" },
          ],
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      data: { id: string; version: number; payloadJson: string };
    };
    const payload = JSON.parse(created.data.payloadJson) as {
      contractVersion: string;
      pdfConformance: string;
      brandHexColor: string;
      renderSlaCompliant: boolean;
      pdfContentDigest: string;
      contentAddressableUri: string;
    };
    expect(payload.contractVersion).toBe("contracts.pdf.render.http.v1");
    expect(payload.pdfConformance).toBe("PDF/A-2b");
    expect(payload.brandHexColor).toBe("#1A2B3C");
    expect(payload.renderSlaCompliant).toBe(true);
    expect(payload.pdfContentDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(payload.contentAddressableUri).toBe(`pdfa://sha256/${payload.pdfContentDigest}.pdf`);

    const reorderedRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-pdf-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f24-idem-pdf-reordered",
        },
        body: JSON.stringify({
          reportId: "rpt-q4-2026",
          templateId: "tpl-executive-summary",
          templateVersion: "v1.2.0",
          brandHexColor: "#1A2B3C",
          pdfConformance: "PDF/A-2b",
          pageSize: "A4",
          locale: "en-US",
          templateNodes: [baseNodes[2], baseNodes[0], baseNodes[1]],
          renderLatencyMs: 950,
        }),
      })
    );
    expect(reorderedRes.status).toBe(201);
    const reorderedJson = (await reorderedRes.json()) as { data: { payloadJson: string } };
    const reorderedPayload = JSON.parse(reorderedJson.data.payloadJson) as {
      pdfContentDigest: string;
      renderSlaCompliant: boolean;
    };
    expect(reorderedPayload.pdfContentDigest).toBe(payload.pdfContentDigest);
    expect(reorderedPayload.renderSlaCompliant).toBe(false);

    const listRes = await handlers.GET(
      new Request(BASE_URL, { headers: bearer("tenant-pdf-1", ["auditor"]) })
    );
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { data: { id: string }[] };
    expect(listed.data.length).toBe(2);

    const conflictRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-pdf-1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 99, status: "ARCHIVED" }),
      })
    );
    expect(conflictRes.status).toBe(409);

    const patchRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-pdf-1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: created.data.version,
          status: "COMPLETED",
        }),
      })
    );
    expect(patchRes.status).toBe(200);

    const delRes = await handlers.DELETE(
      new Request(`${BASE_URL}?id=${created.data.id}`, {
        method: "DELETE",
        headers: bearer("tenant-pdf-1", ["admin"]),
      })
    );
    expect(delRes.status).toBe(200);
    expect(ledger.length).toBeGreaterThanOrEqual(1);
  });

  it("enforces fail-closed 401/403, cross-tenant IDOR isolation, brand validation, and 400 DAG cycle rejection", async () => {
    const { handlers } = createPdfExportHarness();

    const unauth = await handlers.GET(new Request(BASE_URL));
    expect(unauth.status).toBe(401);

    const forbiddenPost = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...bearer("tenant-a", ["auditor"]), "content-type": "application/json" },
        body: JSON.stringify({
          reportId: "rpt-a",
          templateId: "tpl-a",
          brandHexColor: "#112233",
          templateNodes: [{ id: "n1", kind: "text", content: "Hello", order: 0 }],
        }),
      })
    );
    expect(forbiddenPost.status).toBe(403);

    const invalidHex = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...bearer("tenant-a", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          reportId: "rpt-a",
          templateId: "tpl-a",
          brandHexColor: "not-a-hex",
          templateNodes: [{ id: "n1", kind: "text", content: "Hello", order: 0 }],
        }),
      })
    );
    expect(invalidHex.status).toBe(400);

    const createdRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-a", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f24-tenant-a-job",
        },
        body: JSON.stringify({
          reportId: "rpt-a",
          templateId: "tpl-a",
          brandHexColor: "#00ff88",
          templateNodes: [{ id: "n1", kind: "text", content: "Tenant A", order: 0 }],
        }),
      })
    );
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as { data: { id: string; version: number } };

    const crossTenantGet = await handlers.GET(
      new Request(BASE_URL, { headers: bearer("tenant-b", ["admin"]) })
    );
    expect(crossTenantGet.status).toBe(200);
    const crossList = (await crossTenantGet.json()) as { data: { id: string }[] };
    expect(crossList.data).toHaveLength(0);

    const crossTenantPatch = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-b", ["admin"]), "content-type": "application/json" },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: created.data.version,
          status: "FAILED",
        }),
      })
    );
    expect(crossTenantPatch.status).toBe(404);

    const crossTenantDelete = await handlers.DELETE(
      new Request(`${BASE_URL}?id=${created.data.id}`, {
        method: "DELETE",
        headers: bearer("tenant-b", ["admin"]),
      })
    );
    expect(crossTenantDelete.status).toBe(404);

    const cyclicDag = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...bearer("tenant-a", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          reportId: "rpt-cycle",
          templateId: "tpl-cycle",
          brandHexColor: "#334455",
          templateNodes: [{ id: "n1", kind: "text", content: "Cycle", order: 0 }],
          pipelineNodes: ["ast", "html"],
          pipelineEdges: [
            { from: "ast", to: "html" },
            { from: "html", to: "ast" },
          ],
        }),
      })
    );
    expect(cyclicDag.status).toBe(400);
  });
});
