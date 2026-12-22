import { createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch16PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import { verifyHmacSignature } from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const migratorCreateSchema = z
  .object({
    sourceProvider: z.enum(["calendly", "chilipiper"]),
    eventTypesImported: z.number().int().min(0),
    routingRulesImported: z.number().int().min(0),
    teamsImported: z.number().int().min(0),
    ruleFidelityPct: z.number().min(0).max(100),
    estimatedMinutes: z.number().min(0),
    legacyBookingUrls: z.array(z.string().trim().url().max(2048)).max(50).default([]),
    oauthTokenRaw: z.string().min(8).optional(),
    idempotencyKey: z.string().min(4).optional(),
    migrationNodes: z.array(z.string()).optional(),
    migrationEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  })
  .refine((v) => {
    const provider = v.sourceProvider === "calendly" ? "calendly.com" : "chilipiper.com";
    const slugs = new Set<string>();
    for (const source of Array.from(new Set(v.legacyBookingUrls))) {
      let url: URL;
      try {
        url = new URL(source);
      } catch {
        return false;
      }
      if (
        url.protocol !== "https:" ||
        url.port ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        url.pathname === "/" ||
        !(url.hostname === provider || url.hostname.endsWith("." + provider))
      )
        return false;
      const slug = toRedirectSlug(source, v.sourceProvider);
      if (slugs.has(slug)) return false;
      slugs.add(slug);
    }
    return true;
  }, "Invalid provider URL or duplicate destination");
const migratorUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "DEGRADED_FALLBACK"]).optional(),
  ruleFidelityPct: z.number().min(0).max(100).optional(),
  estimatedMinutes: z.number().min(0).optional(),
});

type MigratorCreateInput = z.infer<typeof migratorCreateSchema>;
type MigratorUpdateInput = z.infer<typeof migratorUpdateSchema>;

interface RedirectRule301 {
  fromUrl: string;
  toSlug: string;
  statusCode: 301;
}

interface MigrationPlanEvaluation {
  slaCompliant: boolean;
  dedupedLegacyUrls: string[];
  r29RedirectRules: RedirectRule301[];
  oauthTokenHash: string | null;
  oauthTokenPurged: true;
  migrationDigest: string;
  manifestSignature: string;
}

interface CalendlyChiliPiperMigratorPrismaDeps {
  prisma: Pick<AlcalenBatch16PrismaClient, "alcalenMigratorF78" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function toRedirectSlug(rawUrl: string, sourceProvider: MigratorCreateInput["sourceProvider"]): string {
  const pathname = new URL(rawUrl).pathname;
  const normalized = pathname
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "");
  const suffix = normalized.length > 0 ? normalized : "booking";
  return `/book/${sourceProvider}/${suffix}`;
}

function dedupeLegacyUrls(urls: readonly string[]): string[] {
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const raw of urls) {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    deduped.push(trimmed);
  }
  return deduped;
}

function signPlan(
  input: Pick<
    MigratorCreateInput,
    | "sourceProvider"
    | "eventTypesImported"
    | "routingRulesImported"
    | "teamsImported"
    | "ruleFidelityPct"
    | "estimatedMinutes"
  >,
  tenantId: string,
  signingSecret: string,
  dedupedLegacyUrls: string[],
  oauthTokenHash: string | null,
  oauthTokenPurged: boolean,
  slaCompliant: boolean
) {
  const canonical = [
    tenantId,
    input.sourceProvider,
    String(input.eventTypesImported),
    String(input.routingRulesImported),
    String(input.teamsImported),
    String(input.ruleFidelityPct),
    String(input.estimatedMinutes),
    String(slaCompliant),
    dedupedLegacyUrls.join(","),
    oauthTokenHash ?? "none",
    String(oauthTokenPurged),
  ].join("|");
  const migrationDigest = createHmac("sha256", signingSecret).update(canonical).digest("hex");
  const manifestSignature = createHmac("sha256", signingSecret).update(migrationDigest).digest("hex");

  return { migrationDigest, manifestSignature };
}
function evaluateMigrationPlan(
  tenantId: string,
  input: MigratorCreateInput,
  signingSecret: string
): MigrationPlanEvaluation {
  const slaCompliant = input.estimatedMinutes <= 10 && input.ruleFidelityPct >= 95;
  const dedupedLegacyUrls = dedupeLegacyUrls(input.legacyBookingUrls);
  const r29RedirectRules: RedirectRule301[] = dedupedLegacyUrls.map((fromUrl) => ({
    fromUrl,
    toSlug: toRedirectSlug(fromUrl, input.sourceProvider),
    statusCode: 301,
  }));
  const oauthTokenHash = input.oauthTokenRaw
    ? createHmac("sha256", signingSecret).update(`${tenantId}|${input.oauthTokenRaw}`).digest("hex")
    : null;
  const oauthTokenPurged = true as const;
  const { migrationDigest, manifestSignature } = signPlan(
    input,
    tenantId,
    signingSecret,
    dedupedLegacyUrls,
    oauthTokenHash,
    oauthTokenPurged,
    slaCompliant
  );
  return {
    slaCompliant,
    dedupedLegacyUrls,
    r29RedirectRules,
    oauthTokenHash,
    oauthTokenPurged,
    migrationDigest,
    manifestSignature,
  };
}

function verifyMigrationManifestSignature(
  migrationDigest: string,
  signatureHex: string,
  signingSecret: string
): boolean {
  return verifyHmacSignature(migrationDigest, signatureHex, signingSecret);
}

function buildMigrationPayload(
  input: MigratorCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const evaluation = evaluateMigrationPlan(tenantId, input, signingSecret);
  return {
    contractVersion: "internal.core.v1",
    featureId: "R18-F78",
    sourceProvider: input.sourceProvider,
    eventTypesImported: input.eventTypesImported,
    routingRulesImported: input.routingRulesImported,
    teamsImported: input.teamsImported,
    ruleFidelityPct: input.ruleFidelityPct,
    estimatedMinutes: input.estimatedMinutes,
    legacyBookingUrls: evaluation.dedupedLegacyUrls,
    r29RedirectRules: evaluation.r29RedirectRules,
    slaCompliant: evaluation.slaCompliant,
    oauthTokenHash: evaluation.oauthTokenHash,
    oauthTokenPurged: evaluation.oauthTokenPurged,
    migrationDigest: evaluation.migrationDigest,
    manifestSignature: evaluation.manifestSignature,
    degradedFallback: degraded,
  };
}

function createCalendlyChiliPiperMigratorPrismaRouteHandlers(deps: CalendlyChiliPiperMigratorPrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      const current = { ...JSON.parse(row.payloadJson), ...params.payload };
      const slaCompliant = current.estimatedMinutes <= 10 && current.ruleFidelityPct >= 95;
      const proof = signPlan(
        current,
        params.tenantId,
        deps.signingSecret,
        current.legacyBookingUrls,
        current.oauthTokenHash,
        current.oauthTokenPurged,
        slaCompliant
      );
      return super.updateWithOptimisticLock({
        ...params,
        payload: { ...params.payload, ...proof, slaCompliant },
      });
    }
  }
  const repository = new LifecycleRepository(
    "R18-F78",
    deps.prisma.alcalenMigratorF78,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers({
    featureId: "R18-F78",
    eventType: "com.meridian.r18.calendly_chilipiper_migrator.v1",
    routePath: "/api/v2/alcalen/calendly-chilipiper-migrator",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: migratorCreateSchema,
    updateSchema: migratorUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.migrationNodes && input.migrationEdges
        ? { nodes: input.migrationNodes, edges: input.migrationEdges }
        : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildMigrationPayload(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  createCalendlyChiliPiperMigratorPrismaRouteHandlers,
  evaluateMigrationPlan,
  migratorCreateSchema,
  migratorUpdateSchema,
  verifyMigrationManifestSignature,
};
export type {
  CalendlyChiliPiperMigratorPrismaDeps,
  MigrationPlanEvaluation,
  MigratorCreateInput,
  MigratorUpdateInput,
  RedirectRule301,
};
