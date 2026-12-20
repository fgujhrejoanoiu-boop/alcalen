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
  externalId: z.string().min(1),
  title: z.string().min(1),
  durationMinutes: z.number().int().min(5).max(480),
  category: z.enum(["sales", "support", "clinical", "interview", "general"]).default("general"),
});

const onboardingImporterCreateSchema = z.object({
  workspaceSlug: z.string().min(2),
  sourceProvider: importSourceProviderSchema,
  stage: onboardingStageSchema.default("DISCOVER"),
  completedSteps: z.array(z.string().min(1)).default([]),
  totalSteps: z.number().int().min(1).max(20).default(4),
  importedTemplates: z.array(importedTemplateSchema).default([]),
  lcpMs: z.number().min(0).max(30000).default(850),
  idempotencyKey: z.string().min(4).optional(),
  workflowNodes: z.array(z.string()).optional(),
  workflowEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const onboardingImporterUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "PAUSED", "COMPLETED", "DEGRADED_FALLBACK"]).optional(),
  stage: onboardingStageSchema.optional(),
  completedSteps: z.array(z.string().min(1)).optional(),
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
  return templates.map((tpl) => {
    const cleanSlug = tpl.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    return {
      templateId: `${provider}:${tpl.externalId.trim()}`,
      slug: cleanSlug || `template-${tpl.externalId.trim()}`,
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

function createOnboardingImporterPrismaRouteHandlers(deps: OnboardingImporterPrismaDeps) {
  const repository = new PrismaAlcalenStateRepository(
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
