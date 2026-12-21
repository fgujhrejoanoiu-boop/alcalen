import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch6PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const SLA_TARGET_MS_PER_PAGE = 180;
const CONTRACT_VERSION = "contracts.pdf.ops.http.v1";

const ocrJobStatusSchema = z.enum(["ACTIVE", "PARSED", "ESCALATED_VLM", "DEGRADED_FALLBACK"]);

const ocrEngineSchema = z.enum(["tesseract_fast", "surya_layout", "paddle_ocr", "minicpm_v_vision"]);

const wordBoundingBoxSchema = z
  .object({
    text: z.string().min(1),
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    w: z.number().min(0).max(1),
    h: z.number().min(0).max(1),
    confidence: z.number().min(0).max(1),
  })
  .refine((box) => box.x + box.w <= 1.0001 && box.y + box.h <= 1.0001, {
    message: "Bounding box must remain within normalized [0, 1] page bounds",
  });

const r34NeuralOcrCreateSchema = z
  .object({
    documentId: z.string().min(1),
    attachmentName: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .refine((v) => !v.includes("/") && !v.includes("\\") && !v.includes(String.fromCharCode(0))),
    mimeType: z.string().min(1).default("application/pdf"),
    pageCount: z.number().int().min(1).max(200).default(1),
    confidenceScore: z.number().min(0).max(1),
    hasComplexTables: z.boolean().default(false),
    wordBoxes: z
      .array(wordBoundingBoxSchema)
      .max(10000)
      .refine(
        (v) => v.every((b) => b.w > 0 && b.h > 0 && b.x + b.w <= 1 && b.y + b.h <= 1),
        "Invalid page coordinates"
      )
      .default([]),
    markdownTables: z.array(z.string()).default([]),
    markdownTableCount: z.number().int().min(0).optional(),
    msPerPage: z.number().min(0),
    contentBase64: z.string().optional(),
    idempotencyKey: z.string().min(4).optional(),
    ingestNodes: z.array(z.string()).optional(),
    ingestEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  })
  .refine((v) => {
    const mt = new Map([
      ["pdf", "application/pdf"],
      ["jpg", "image/jpeg"],
      ["jpeg", "image/jpeg"],
      ["png", "image/png"],
      ["tif", "image/tiff"],
      ["tiff", "image/tiff"],
    ]);
    return (
      v.attachmentName.includes(".") &&
      mt.get(v.attachmentName.toLowerCase().split(".").at(-1) ?? "") === v.mimeType
    );
  }, "File type and extension must match");
const r34NeuralOcrUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "DEGRADED_FALLBACK"]).optional(),
  msPerPage: z.number().min(0).optional(),
});

type OcrJobStatus = z.infer<typeof ocrJobStatusSchema>;
type OcrEngine = z.infer<typeof ocrEngineSchema>;
type WordBoundingBox = z.infer<typeof wordBoundingBoxSchema>;
type R34NeuralOcrCreateInput = z.infer<typeof r34NeuralOcrCreateSchema>;
type R34NeuralOcrUpdateInput = z.infer<typeof r34NeuralOcrUpdateSchema>;

interface R34NeuralOcrPrismaDeps {
  prisma: Pick<AlcalenBatch6PrismaClient, "alcalenOcrExtractionJobF30" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function selectOcrEngine(confidenceScore: number, hasComplexTables: boolean): OcrEngine {
  if (confidenceScore >= 0.9 && !hasComplexTables) {
    return "tesseract_fast";
  }
  if (confidenceScore >= 0.78) {
    return "surya_layout";
  }
  if (confidenceScore >= 0.6) {
    return "paddle_ocr";
  }
  return "minicpm_v_vision";
}

function computeAttachmentDigest(tenantId: string, input: R34NeuralOcrCreateInput): string {
  const source = input.contentBase64
    ? `${tenantId}:${input.contentBase64}`
    : JSON.stringify({
        tenantId,
        documentId: input.documentId,
        attachmentName: input.attachmentName,
        mimeType: input.mimeType,
        pageCount: input.pageCount,
      });
  return createHash("sha256").update(source).digest("hex");
}

function buildOcrExtractionPayload(
  input: R34NeuralOcrCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const selectedEngine = selectOcrEngine(input.confidenceScore, input.hasComplexTables);
  const attachmentDigest = computeAttachmentDigest(tenantId, input);
  const normalizedWordBoxes = input.wordBoxes.map((box) => ({
    text: box.text,
    x: Number(box.x.toFixed(4)),
    y: Number(box.y.toFixed(4)),
    w: Number(box.w.toFixed(4)),
    h: Number(box.h.toFixed(4)),
    confidence: Number(box.confidence.toFixed(4)),
  }));
  const markdownTableCount = input.markdownTableCount ?? input.markdownTables.length;
  const slaCompliant = input.msPerPage < SLA_TARGET_MS_PER_PAGE;
  const canonicalManifest = JSON.stringify({
    tenantId,
    contractVersion: CONTRACT_VERSION,
    documentId: input.documentId,
    attachmentName: input.attachmentName,
    attachmentDigest,
    selectedEngine,
    confidenceScore: input.confidenceScore,
    hasComplexTables: input.hasComplexTables,
    wordBoxCount: normalizedWordBoxes.length,
    markdownTableCount,
    msPerPage: input.msPerPage,
    slaCompliant,
  });
  const extractionManifestDigest = createHmac("sha256", signingSecret)
    .update(canonicalManifest)
    .digest("hex");

  return {
    contractVersion: CONTRACT_VERSION,
    documentId: input.documentId,
    attachmentName: input.attachmentName,
    mimeType: input.mimeType,
    pageCount: input.pageCount,
    confidenceScore: input.confidenceScore,
    hasComplexTables: input.hasComplexTables,
    selectedEngine,
    wordBoxes: normalizedWordBoxes,
    markdownTables: input.markdownTables,
    markdownTableCount,
    attachmentDigest,
    msPerPage: input.msPerPage,
    slaTargetMsPerPage: SLA_TARGET_MS_PER_PAGE,
    slaCompliant,
    extractionManifestDigest,
    degradedFallback: degraded,
  };
}

function createR34NeuralOcrPrismaRouteHandlers(deps: R34NeuralOcrPrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      const measurement = params.payload.msPerPage;
      if (typeof measurement === "number")
        return super.updateWithOptimisticLock({
          ...params,
          payload: { ...params.payload, slaCompliant: measurement < 180 },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new LifecycleRepository(
    "R18-F30",
    deps.prisma.alcalenOcrExtractionJobF30,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<R34NeuralOcrCreateInput, R34NeuralOcrUpdateInput>({
    featureId: "R18-F30",
    eventType: "com.meridian.r18.r34_neural_ocr_r43_attachment_ingestion.v1",
    routePath: "/api/v2/alcalen/r34-neural-ocr-r43-attachment-ingestion",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: r34NeuralOcrCreateSchema,
    updateSchema: r34NeuralOcrUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.ingestNodes && input.ingestEdges ? { nodes: input.ingestNodes, edges: input.ingestEdges } : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildOcrExtractionPayload(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  buildOcrExtractionPayload,
  CONTRACT_VERSION,
  computeAttachmentDigest,
  createR34NeuralOcrPrismaRouteHandlers,
  ocrEngineSchema,
  ocrJobStatusSchema,
  r34NeuralOcrCreateSchema,
  r34NeuralOcrUpdateSchema,
  selectOcrEngine,
  SLA_TARGET_MS_PER_PAGE,
  wordBoundingBoxSchema,
};
export type {
  OcrEngine,
  OcrJobStatus,
  R34NeuralOcrCreateInput,
  R34NeuralOcrPrismaDeps,
  R34NeuralOcrUpdateInput,
  WordBoundingBox,
};
