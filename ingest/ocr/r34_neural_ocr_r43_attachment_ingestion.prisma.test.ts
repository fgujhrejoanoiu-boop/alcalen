import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createR34NeuralOcrPrismaRouteHandlers,
  type R34NeuralOcrPrismaDeps,
  selectOcrEngine,
} from "./r34_neural_ocr_prisma_repository";

const SECRET = "alcalen-f30-neural-ocr-signing-secret-2026-prod";
const BASE_URL = "https://app.alcalen.test/api/v2/alcalen/r34-neural-ocr-r43-attachment-ingestion";

function createNeuralOcrHarness() {
  const rows: AlcalenStateRow[] = [];
  const ledger: AlcalenUsageLedgerRow[] = [];

  const delegate = {
    async create({ data }: { data: Omit<AlcalenStateRow, "deletedAt" | "createdAt" | "updatedAt"> }) {
      const row: AlcalenStateRow = {
        ...data,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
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
    alcalenOcrExtractionJobF30: delegate,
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

  const deps: R34NeuralOcrPrismaDeps = {
    prisma,
    resolveAuth: createDbAlcalenAuthResolver({ prisma, signingSecret: SECRET }),
    signingSecret: SECRET,
  };
  return { handlers: createR34NeuralOcrPrismaRouteHandlers(deps), ledger };
}

function bearer(tenantId: string, roles: ("admin" | "operator" | "auditor")[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  const token = issueAlcalenBearerToken(
    { sub: `usr-f30-${tenantId}`, tenantId, roles, iat: nowSec, exp: nowSec + 3600 },
    SECRET
  );
  return { authorization: `Bearer ${token}` };
}

describe("R18-F30 R34 Neural OCR & R43 Attachment Ingestion Prisma Route Suite", () => {
  it("routes OCR engines by confidence score and complex table flag", () => {
    expect(selectOcrEngine(0.95, false)).toBe("tesseract_fast");
    expect(selectOcrEngine(0.95, true)).toBe("surya_layout");
    expect(selectOcrEngine(0.82, false)).toBe("surya_layout");
    expect(selectOcrEngine(0.65, false)).toBe("paddle_ocr");
    expect(selectOcrEngine(0.45, false)).toBe("minicpm_v_vision");
  });

  it("runs POST/idempotency/GET/PATCH/DELETE lifecycle with OCR SLA, SHA-256 digest, 409 lock, and ledger", async () => {
    const { handlers, ledger } = createNeuralOcrHarness();

    const createRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-ocr-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f30-idem-ocr-1",
        },
        body: JSON.stringify({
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
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      data: { id: string; version: number; payloadJson: string };
    };
    const payload = JSON.parse(created.data.payloadJson) as {
      contractVersion: string;
      selectedEngine: string;
      attachmentDigest: string;
      markdownTableCount: number;
      wordBoxes: { text: string; x: number; y: number }[];
      slaTargetMsPerPage: number;
      slaCompliant: boolean;
      extractionManifestDigest: string;
    };
    expect(payload.contractVersion).toBe("contracts.pdf.ops.http.v1");
    expect(payload.selectedEngine).toBe("tesseract_fast");
    expect(payload.attachmentDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(payload.markdownTableCount).toBe(1);
    expect(payload.wordBoxes[0].x).toBe(0.1235);
    expect(payload.slaTargetMsPerPage).toBe(180);
    expect(payload.slaCompliant).toBe(true);
    expect(payload.extractionManifestDigest).toMatch(/^[a-f0-9]{64}$/);

    const replayRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-ocr-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f30-idem-ocr-1",
        },
        body: JSON.stringify({
          documentId: "doc-inv-2026-01",
          attachmentName: "invoice-2026-01.pdf",
          confidenceScore: 0.94,
          msPerPage: 142,
        }),
      })
    );
    expect(replayRes.status).toBe(200);
    const replayed = (await replayRes.json()) as { data: { id: string } };
    expect(replayed.data.id).toBe(created.data.id);

    const vlmRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-ocr-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f30-idem-vlm-2",
        },
        body: JSON.stringify({
          documentId: "doc-scan-2026-02",
          attachmentName: "scan-low-conf.pdf",
          confidenceScore: 0.42,
          hasComplexTables: true,
          msPerPage: 245,
        }),
      })
    );
    expect(vlmRes.status).toBe(201);
    const vlmJson = (await vlmRes.json()) as { data: { payloadJson: string } };
    const vlmPayload = JSON.parse(vlmJson.data.payloadJson) as {
      selectedEngine: string;
      slaCompliant: boolean;
    };
    expect(vlmPayload.selectedEngine).toBe("minicpm_v_vision");
    expect(vlmPayload.slaCompliant).toBe(false);

    const listRes = await handlers.GET(
      new Request(BASE_URL, { headers: bearer("tenant-ocr-1", ["auditor"]) })
    );
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { data: { id: string }[] };
    expect(listed.data.length).toBe(2);

    const conflictRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-ocr-1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 99, status: "PARSED" }),
      })
    );
    expect(conflictRes.status).toBe(409);

    const patchRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-ocr-1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: created.data.version,
          status: "PARSED",
          msPerPage: 135,
        }),
      })
    );
    expect(patchRes.status).toBe(200);

    const delRes = await handlers.DELETE(
      new Request(`${BASE_URL}?id=${created.data.id}`, {
        method: "DELETE",
        headers: bearer("tenant-ocr-1", ["admin"]),
      })
    );
    expect(delRes.status).toBe(200);
    expect(ledger.length).toBeGreaterThanOrEqual(1);
  });

  it("enforces fail-closed 401/403, cross-tenant IDOR isolation, and 400 DAG cycle rejection", async () => {
    const { handlers } = createNeuralOcrHarness();

    const unauth = await handlers.GET(new Request(BASE_URL));
    expect(unauth.status).toBe(401);

    const forbiddenPost = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...bearer("tenant-a", ["auditor"]), "content-type": "application/json" },
        body: JSON.stringify({
          documentId: "doc-a-1",
          attachmentName: "contract.pdf",
          confidenceScore: 0.85,
          msPerPage: 150,
        }),
      })
    );
    expect(forbiddenPost.status).toBe(403);

    const createdRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-a", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f30-tenant-a-ocr",
        },
        body: JSON.stringify({
          documentId: "doc-a-1",
          attachmentName: "contract.pdf",
          confidenceScore: 0.85,
          msPerPage: 150,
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
          status: "ESCALATED_VLM",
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
          documentId: "doc-cycle-1",
          attachmentName: "cyclic.pdf",
          confidenceScore: 0.91,
          msPerPage: 120,
          ingestNodes: ["step-a", "step-b"],
          ingestEdges: [
            { from: "step-a", to: "step-b" },
            { from: "step-b", to: "step-a" },
          ],
        }),
      })
    );
    expect(cyclicDag.status).toBe(400);
  });
});
