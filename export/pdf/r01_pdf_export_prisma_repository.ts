import { createHash } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch5PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const PDF_RENDER_P95_SLA_MS = 900;
const PDF_CONTRACT_VERSION = "contracts.pdf.render.http.v1";
const PDF_CONFORMANCE_STANDARD = "PDF/A-2b";
const BRAND_HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

const pdfTemplateNodeSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["header", "section", "table", "chart", "footer", "text"]),
  content: z
    .string()
    .max(16000)
    .refine(
      (v) => !/<\s*(?:[a-zA-Z/!?])/.test(v) && !v.includes(String.fromCharCode(0)),
      "Only plain text is accepted"
    ),
  order: z.number().int().min(0),
});

const r01PdfExportCreateSchema = z.object({
  reportId: z.string().min(2),
  templateId: z.string().min(2),
  templateVersion: z.string().min(2).default("v1.0.0"),
  brandHexColor: z.string().regex(BRAND_HEX_COLOR_REGEX, "brandHexColor must be a 6-digit hex color"),
  pdfConformance: z.literal(PDF_CONFORMANCE_STANDARD).default(PDF_CONFORMANCE_STANDARD),
  pageSize: z.enum(["A4", "LETTER"]).default("A4"),
  locale: z.string().min(2).default("en-US"),
  includeWatermark: z.boolean().default(false),
  templateNodes: z
    .array(pdfTemplateNodeSchema)
    .min(1)
    .max(256)
    .refine(
      (v) =>
        new Set(v.map((n) => n.id)).size === v.length && new Set(v.map((n) => n.order)).size === v.length,
      "Nonunique node ID or order"
    ),
  renderLatencyMs: z.number().min(0).default(240),
  idempotencyKey: z.string().min(4).optional(),
  pipelineNodes: z.array(z.string()).optional(),
  pipelineEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const r01PdfExportUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["QUEUED", "ARCHIVED", "FAILED"]).optional(),
  brandHexColor: z.never().optional(),
  includeWatermark: z.never().optional(),
  renderLatencyMs: z.never().optional(),
});

type PdfTemplateNode = z.infer<typeof pdfTemplateNodeSchema>;
type R01PdfExportCreateInput = z.infer<typeof r01PdfExportCreateSchema>;
type R01PdfExportUpdateInput = z.infer<typeof r01PdfExportUpdateSchema>;

interface R01PdfExportPrismaDeps {
  prisma: Pick<AlcalenBatch5PrismaClient, "alcalenDocumentExportJobF24" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function serializeDeterministicAst(nodes: readonly PdfTemplateNode[]): PdfTemplateNode[] {
  return [...nodes].sort((a, b) => {
    if (a.order !== b.order) {
      return a.order - b.order;
    }
    return a.id.localeCompare(b.id);
  });
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function buildDeterministicHtml(
  nodes: readonly PdfTemplateNode[],
  brandHexColor: string,
  pdfConformance: string
): string {
  const sections = nodes
    .map(
      (node) =>
        `<section data-node-id="${escapeHtml(node.id)}" data-kind="${node.kind}">${escapeHtml(node.content)}</section>`
    )
    .join("");
  return `<article data-conformance="${pdfConformance}" data-brand="${brandHexColor.toUpperCase()}">${sections}</article>`;
}

function buildPdfExportArtifact(
  input: R01PdfExportCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const normalizedBrandHex = input.brandHexColor.toUpperCase();
  const orderedAst = serializeDeterministicAst(input.templateNodes);
  const canonicalHtml = buildDeterministicHtml(orderedAst, normalizedBrandHex, input.pdfConformance);
  const canonicalEnvelope = JSON.stringify({
    tenantId,
    contractVersion: PDF_CONTRACT_VERSION,
    reportId: input.reportId,
    templateId: input.templateId,
    templateVersion: input.templateVersion,
    brandHexColor: normalizedBrandHex,
    pdfConformance: input.pdfConformance,
    pageSize: input.pageSize,
    locale: input.locale,
    includeWatermark: input.includeWatermark,
    canonicalHtml,
  });
  const pdfContentDigest = createHash("sha256").update(`${canonicalEnvelope}:${signingSecret}`).digest("hex");
  const renderSlaCompliant = input.renderLatencyMs < PDF_RENDER_P95_SLA_MS;

  return {
    contractVersion: PDF_CONTRACT_VERSION,
    reportId: input.reportId,
    templateId: input.templateId,
    templateVersion: input.templateVersion,
    brandHexColor: normalizedBrandHex,
    pdfConformance: input.pdfConformance,
    pageSize: input.pageSize,
    locale: input.locale,
    includeWatermark: input.includeWatermark,
    astNodeCount: orderedAst.length,
    canonicalHtml,
    contentAddressableUri: `pdfa://sha256/${pdfContentDigest}.pdf`,
    pdfContentDigest,
    renderLatencyMs: input.renderLatencyMs,
    renderSlaThresholdMs: PDF_RENDER_P95_SLA_MS,
    renderSlaCompliant,
    degradedFallback: degraded,
  };
}

function createR01PdfExportPrismaRouteHandlers(deps: R01PdfExportPrismaDeps) {
  class DecisionRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      if (row.version !== params.expectedVersion || row.status === "ARCHIVED")
        return { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (params.status === "ARCHIVED")
        return super.updateWithOptimisticLock({
          ...params,
          payload: { canonicalHtml: null, contentAddressableUri: null, pdfContentDigest: null },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new DecisionRepository(
    "R18-F24",
    deps.prisma.alcalenDocumentExportJobF24,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<R01PdfExportCreateInput, R01PdfExportUpdateInput>({
    featureId: "R18-F24",
    eventType: "com.meridian.r18.r01_deterministic_pdf_branded_report_export.v1",
    routePath: "/api/v2/alcalen/pdf-export",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: r01PdfExportCreateSchema,
    updateSchema: r01PdfExportUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.pipelineNodes && input.pipelineEdges
        ? { nodes: input.pipelineNodes, edges: input.pipelineEdges }
        : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildPdfExportArtifact(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  BRAND_HEX_COLOR_REGEX,
  buildDeterministicHtml,
  buildPdfExportArtifact,
  createR01PdfExportPrismaRouteHandlers,
  PDF_CONFORMANCE_STANDARD,
  PDF_CONTRACT_VERSION,
  PDF_RENDER_P95_SLA_MS,
  pdfTemplateNodeSchema,
  r01PdfExportCreateSchema,
  r01PdfExportUpdateSchema,
  serializeDeterministicAst,
};
export type { PdfTemplateNode, R01PdfExportCreateInput, R01PdfExportPrismaDeps, R01PdfExportUpdateInput };
