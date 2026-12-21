import { createHash } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch4PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const ONBOARDING_STAGES = ["DISCOVER", "IMPORT", "TEMPLATE_PREVIEW", "ACTIVATED"] as const;
const LCP_SLA_BUDGET_MS = 1200;

const onboardingStageSchema = z.enum(ONBOARDING_STAGES);
const importSourceProviderSchema = z.enum(["calendly", "chilipiper", "csv", "ics"]);

const importedTemplateSchema = z.object({
  externalId: z.string().trim().min(1).max(160),
  title: z.string().trim().min(1).max(250),
  durationMinutes: z.number().int().min(5).max(480),
  category: z.enum(["sales", "support", "clinical", "interview", "general"]).default("general"),
});

const onboardingImporterCreateSchema = z
  .object({
    workspaceSlug: z
      .string()
      .trim()
      .toLowerCase()
      .min(2)
      .max(80)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    timezone: z
      .string()
      .max(80)
      .refine((value) => {
        try {
          new Intl.DateTimeFormat("en", { timeZone: value });
          return !/^[+-]/.test(value);
        } catch {
          return false;
        }
      }, "Invalid time zone")
      .optional(),
    sourceProvider: importSourceProviderSchema,
    stage: onboardingStageSchema.default("DISCOVER"),
    completedSteps: z.array(z.string().trim().min(1).max(128)).max(20).default([]),
    totalSteps: z.number().int().min(1).max(20).default(4),
    importedTemplates: z
      .array(importedTemplateSchema)
      .max(500)
      .refine(
        (templates) => new Set(templates.map((t) => t.externalId)).size === templates.length,
        "Duplicate provider template ID"
      )
      .default([]),
    lcpMs: z.number().min(0).max(30000).default(850),
    idempotencyKey: z.string().min(4).optional(),
    workflowNodes: z.array(z.string()).optional(),
    workflowEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  })
  .refine(
    (input) =>
      new Set(input.completedSteps).size === input.completedSteps.length &&
      input.completedSteps.length <= input.totalSteps &&
      (input.stage !== "ACTIVATED" || input.completedSteps.length === input.totalSteps),
    "Inconsistent onboarding checkpoints"
  );

const onboardingImporterUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "PAUSED", "COMPLETED", "DEGRADED_FALLBACK"]).optional(),
  stage: onboardingStageSchema.optional(),
  completedSteps: z
    .array(z.string().trim().min(1).max(128))
    .max(20)
    .refine((steps) => new Set(steps).size === steps.length)
    .optional(),
  lcpMs: z.number().min(0).max(30000).optional(),
});

type OnboardingStage = z.infer<typeof onboardingStageSchema>;
type ImportSourceProvider = z.infer<typeof importSourceProviderSchema>;
type ImportedTemplateInput = z.infer<typeof importedTemplateSchema>;
type OnboardingImporterCreateInput = z.infer<typeof onboardingImporterCreateSchema>;
type OnboardingImporterUpdateInput = z.infer<typeof onboardingImporterUpdateSchema>;

interface NormalizedProviderProfile {
  provider: ImportSourceProvider;
  adapterKey: string;
  ingestionMode: "oauth_api" | "file_upload" | "calendar_feed";
  supportsLiveSync: boolean;
}

interface NormalizedTemplate {
  templateId: string;
  slug: string;
  title: string;
  durationMinutes: number;
  category: ImportedTemplateInput["category"];
  sourceProvider: ImportSourceProvider;
}

interface OnboardingStateMachineResult {
  currentStage: OnboardingStage;
  nextStage: OnboardingStage | null;
  stageIndex: number;
  completionPercent: number;
  disclosurePanel: "welcome_connect" | "import_mapping" | "interactive_preview" | "live_workspace";
}

interface OnboardingImporterPrismaDeps {
  prisma: Pick<AlcalenBatch4PrismaClient, "alcalenOnboardingProgressF19" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

const PROVIDER_PROFILES: Record<ImportSourceProvider, NormalizedProviderProfile> = {
  calendly: {
    provider: "calendly",
    adapterKey: "alcalen.importer.calendly.v1",
    ingestionMode: "oauth_api",
    supportsLiveSync: true,
  },
  chilipiper: {
    provider: "chilipiper",
    adapterKey: "alcalen.importer.chilipiper.v1",
    ingestionMode: "oauth_api",
    supportsLiveSync: true,
  },
  csv: {
    provider: "csv",
    adapterKey: "alcalen.importer.csv.v1",
    ingestionMode: "file_upload",
    supportsLiveSync: false,
  },
  ics: {
    provider: "ics",
    adapterKey: "alcalen.importer.ics.v1",
    ingestionMode: "calendar_feed",
    supportsLiveSync: true,
  },
};

const STAGE_DISCLOSURE_PANELS: Record<OnboardingStage, OnboardingStateMachineResult["disclosurePanel"]> = {
  DISCOVER: "welcome_connect",
  IMPORT: "import_mapping",
  TEMPLATE_PREVIEW: "interactive_preview",
  ACTIVATED: "live_workspace",
};

function normalizeSourceProvider(provider: ImportSourceProvider): NormalizedProviderProfile {
  return PROVIDER_PROFILES[provider];
}

function normalizeImportedTemplates(
  provider: ImportSourceProvider,
  templates: readonly ImportedTemplateInput[]
): NormalizedTemplate[] {
  const used = new Set(["admin", "api", "login", "settings", "team", "auth"]);
  const slugs = new Map<string, string>();
  for (const tpl of templates
    .slice()
    .sort((a, b) => Number(a.externalId > b.externalId) - Number(a.externalId < b.externalId))) {
    const cleanSlug = tpl.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    const base = cleanSlug.slice(0, 65).replace(/-+$/, "") || "template";
    let slug = base;
    for (let suffix = 2; used.has(slug); suffix++) slug = base + "-" + suffix;
    used.add(slug);
    slugs.set(tpl.externalId, slug);
  }
  return templates.map((tpl) => {
    const slug = slugs.get(tpl.externalId);
    if (!slug) throw new Error("Missing template mapping");
    return {
      templateId: `${provider}:${tpl.externalId.trim()}`,
      slug,
      title: tpl.title.trim(),
      durationMinutes: tpl.durationMinutes,
      category: tpl.category,
      sourceProvider: provider,
    };
  });
}

function computeCompletionPercent(
  stage: OnboardingStage,
  completedStepsCount: number,
  totalSteps: number
): number {
  const stageIdx = ONBOARDING_STAGES.indexOf(stage);
  const stagePercent = Math.round(((stageIdx + 1) / ONBOARDING_STAGES.length) * 100);
  const stepPercent = Math.min(100, Math.round((completedStepsCount / Math.max(1, totalSteps)) * 100));
  if (stage === "ACTIVATED") {
    return 100;
  }
  return Math.max(stagePercent - 25, Math.min(99, Math.round((stagePercent + stepPercent) / 2)));
}

function evaluateOnboardingStateMachine(
  stage: OnboardingStage,
  completedSteps: readonly string[],
  totalSteps: number
): OnboardingStateMachineResult {
  const stageIndex = ONBOARDING_STAGES.indexOf(stage);
  const nextStage =
    stageIndex >= 0 && stageIndex + 1 < ONBOARDING_STAGES.length ? ONBOARDING_STAGES[stageIndex + 1] : null;
  const uniqueSteps = new Set(completedSteps);
  const completionPercent = computeCompletionPercent(stage, uniqueSteps.size, totalSteps);
  return {
    currentStage: stage,
    nextStage,
    stageIndex,
    completionPercent,
    disclosurePanel: STAGE_DISCLOSURE_PANELS[stage],
  };
}

class OnboardingRepository extends PrismaAlcalenStateRepository {
  override async updateWithOptimisticLock(
    params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
  ) {
    const current = await this.findActiveById(params.tenantId, params.id);
    if (!current) return { updated: false, reason: "NOT_FOUND" } as const;
    if (current.version !== params.expectedVersion)
      return { updated: false, reason: "VERSION_CONFLICT" } as const;
    const prior = JSON.parse(current.payloadJson);
    const stage = onboardingStageSchema.parse(
      params.payload.stage ?? prior.stage ?? prior.stateMachine.currentStage
    );
    const steps = z
      .array(z.string().trim().min(1))
      .parse(params.payload.completedSteps ?? prior.completedSteps ?? []);
    const total = z
      .number()
      .int()
      .positive()
      .parse(prior.totalSteps ?? 4);
    const distinct = Array.from(new Set(steps));
    if (
      current.status === "COMPLETED" ||
      distinct.length > total ||
      (Array.isArray(prior.completedSteps) &&
        prior.completedSteps.some((step: string) => !distinct.includes(step))) ||
      (prior.stage && ONBOARDING_STAGES.indexOf(stage) < ONBOARDING_STAGES.indexOf(prior.stage)) ||
      (stage === "ACTIVATED" && distinct.length !== total) ||
      (params.status === "COMPLETED" && stage !== "ACTIVATED") ||
      (prior.stage === "ACTIVATED" && stage !== "ACTIVATED")
    ) {
      return { updated: false, reason: "VERSION_CONFLICT" } as const;
    }
    const stateMachine = evaluateOnboardingStateMachine(stage, distinct, total);
    const lcpMs = params.payload.lcpMs ?? prior.lcpMs;
    return super.updateWithOptimisticLock({
      ...params,
      payload: {
        stage,
        completedSteps: distinct,
        stateMachine,
        completionPercent: stateMachine.completionPercent,
        lcpMs,
        lcpSlaCompliant: Number(lcpMs) < LCP_SLA_BUDGET_MS,
      },
    });
  }
}
function createOnboardingImporterPrismaRouteHandlers(deps: OnboardingImporterPrismaDeps) {
  const repository = new OnboardingRepository(
    "R18-F19",
    deps.prisma.alcalenOnboardingProgressF19,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<OnboardingImporterCreateInput, OnboardingImporterUpdateInput>({
    featureId: "R18-F19",
    eventType: "com.meridian.r18.zero_friction_importer_interactive_templates.v1",
    routePath: "/api/v2/alcalen/onboarding-importer",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: onboardingImporterCreateSchema,
    updateSchema: onboardingImporterUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.workflowNodes && input.workflowEdges
        ? { nodes: input.workflowNodes, edges: input.workflowEdges }
        : null,
    computeDomainPayload: (input, actor, degraded) => {
      const providerProfile = normalizeSourceProvider(input.sourceProvider);
      const normalizedTemplates = normalizeImportedTemplates(input.sourceProvider, input.importedTemplates);
      const stateMachine = evaluateOnboardingStateMachine(
        input.stage,
        input.completedSteps,
        input.totalSteps
      );
      const lcpSlaCompliant = input.lcpMs < LCP_SLA_BUDGET_MS;
      const templateDigest = createHash("sha256")
        .update(`${actor.tenantId}:${input.workspaceSlug}:${JSON.stringify(normalizedTemplates)}`)
        .digest("hex");

      return {
        contractVersion: "internal.core.v1",
        workspaceSlug: input.workspaceSlug,
        timezone: input.timezone,
        totalSteps: input.totalSteps,
        completedSteps: input.completedSteps,
        stage: input.stage,
        providerProfile,
        stateMachine,
        completionPercent: stateMachine.completionPercent,
        normalizedTemplates,
        importedTemplateCount: normalizedTemplates.length,
        templateDigest,
        lcpMs: input.lcpMs,
        lcpBudgetMs: LCP_SLA_BUDGET_MS,
        lcpSlaCompliant,
        degradedFallback: degraded,
      };
    },
  });
}

export {
  LCP_SLA_BUDGET_MS,
  ONBOARDING_STAGES,
  computeCompletionPercent,
  createOnboardingImporterPrismaRouteHandlers,
  evaluateOnboardingStateMachine,
  importSourceProviderSchema,
  importedTemplateSchema,
  normalizeImportedTemplates,
  normalizeSourceProvider,
  onboardingImporterCreateSchema,
  onboardingImporterUpdateSchema,
  onboardingStageSchema,
};
export type {
  ImportSourceProvider,
  ImportedTemplateInput,
  NormalizedProviderProfile,
  NormalizedTemplate,
  OnboardingImporterCreateInput,
  OnboardingImporterPrismaDeps,
  OnboardingImporterUpdateInput,
  OnboardingStage,
  OnboardingStateMachineResult,
};
