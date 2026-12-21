import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../../api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch8PrismaClient } from "../../../api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../../api/v2/src/modules/alcalen/alcalen-resilience";
import {
  AlcalenDomainInvariantError,
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../../api/v2/src/modules/alcalen/alcalen-route-handler";

const PRIMARY_WEB_ROUTES = [
  "/event-types",
  "/bookings",
  "/routing-forms",
  "/teams",
  "/apps",
  "/settings/availability",
] as const;

const webShellSessionCreateSchema = z.object({
  userId: z.string().min(1).max(128),
  activeRoute: z.enum(PRIMARY_WEB_ROUTES).default("/bookings"),
  themeTokenSet: z.enum(["light", "dark", "system"]).default("system"),
  commandPaletteEnabled: z.boolean().default(true),
  standaloneModeVerified: z.boolean().default(false),
  lcpMs: z.number().min(0).max(10000).default(780),
  clsScore: z.number().min(0).max(1).default(0.02),
  inpMs: z.number().min(0).max(2000).default(58),
  wcagCriticalViolations: z.number().int().min(0).max(100).default(0),
  idempotencyKey: z.string().min(4).optional(),
  routeNodes: z.array(z.string()).optional(),
  routeEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const webShellSessionUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "HYDRATED", "DEGRADED_STANDALONE", "DEGRADED_FALLBACK"]).optional(),
  lcpMs: z.number().min(0).max(10000).optional(),
});

type WebShellSessionCreateInput = z.infer<typeof webShellSessionCreateSchema>;
type WebShellSessionUpdateInput = z.infer<typeof webShellSessionUpdateSchema>;

interface WebShellSessionPrismaDeps {
  prisma: Pick<AlcalenBatch8PrismaClient, "alcalenWebWorkspaceSessionF38" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function evaluateWebVitalsBudget(
  lcpMs: number,
  clsScore: number,
  inpMs: number,
  wcagCriticalViolations: number
): { vitalsCompliant: boolean; wcagCompliant: boolean; overallCompliant: boolean } {
  const vitalsCompliant = lcpMs < 1200 && clsScore < 0.05 && inpMs < 100;
  const wcagCompliant = wcagCriticalViolations === 0;
  return {
    vitalsCompliant,
    wcagCompliant,
    overallCompliant: vitalsCompliant && wcagCompliant,
  };
}

function createWebShellSessionPrismaRouteHandlers(deps: WebShellSessionPrismaDeps) {
  const scope = new AsyncLocalStorage<{ userId?: string }>();
  function owned(payloadJson: string) {
    const actor = scope.getStore()?.userId;
    return Boolean(actor) && JSON.parse(payloadJson).userId === actor;
  }
  class SessionRepository extends PrismaAlcalenStateRepository {
    override async findActiveById(tenantId: string, id: string) {
      const row = await super.findActiveById(tenantId, id);
      return row && owned(row.payloadJson) ? row : null;
    }
    override async listActive(tenantId: string, status?: string) {
      const rows = await super.listActive(tenantId, status);
      return rows.filter((row) => owned(row.payloadJson));
    }
    override async createOrDeduplicate(
      params: Parameters<PrismaAlcalenStateRepository["createOrDeduplicate"]>[0]
    ) {
      const result = await super.createOrDeduplicate(params);
      if (!owned(result.record.payloadJson))
        throw new AlcalenDomainInvariantError(403, "SESSION_OWNER", "Session unavailable");
      return result;
    }
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      if (row.version !== params.expectedVersion)
        return { updated: false, reason: "VERSION_CONFLICT" } as const;
      const prior = JSON.parse(row.payloadJson);
      const budget = evaluateWebVitalsBudget(
        params.payload.lcpMs ?? prior.lcpMs,
        prior.clsScore,
        prior.inpMs,
        prior.wcagCriticalViolations
      );
      return super.updateWithOptimisticLock({
        ...params,
        payload: {
          ...params.payload,
          vitalsCompliant: budget.vitalsCompliant,
          wcagCompliant: budget.wcagCompliant,
          slaCompliant: budget.overallCompliant,
        },
      });
    }
  }
  const repository = new SessionRepository(
    "R18-F38",
    deps.prisma.alcalenWebWorkspaceSessionF38,
    deps.prisma.alcalenUsageLedger
  );

  const handlers = createAlcalenFeatureRouteHandlers<WebShellSessionCreateInput, WebShellSessionUpdateInput>({
    featureId: "R18-F38",
    eventType: "com.meridian.r18.standalone_web_application.v1",
    routePath: "/api/v2/alcalen/standalone-web-application",
    repository,
    resolveAuth: async (req) => {
      const result = await deps.resolveAuth(req);
      const current = scope.getStore();
      if (current && result.ok) current.userId = result.actor.actorId;
      return result;
    },
    signingSecret: deps.signingSecret,
    createSchema: webShellSessionCreateSchema,
    updateSchema: webShellSessionUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.routeNodes && input.routeEdges ? { nodes: input.routeNodes, edges: input.routeEdges } : null,
    computeDomainPayload: (input, actor, degraded) => {
      if (input.userId !== actor.actorId)
        throw new AlcalenDomainInvariantError(
          403,
          "SHELL_ACTOR_MISMATCH",
          "Cannot open a session for another user"
        );
      const budget = evaluateWebVitalsBudget(
        input.lcpMs,
        input.clsScore,
        input.inpMs,
        input.wcagCriticalViolations
      );
      const sessionBootstrapDigest = createHash("sha256")
        .update(`${actor.tenantId}:${input.userId}:${input.activeRoute}:${input.themeTokenSet}`)
        .digest("hex");
      return {
        contractVersion: "contracts.ui.webshell.npm.v1",
        userId: input.userId,
        activeRoute: input.activeRoute,
        supportedRoutes: [...PRIMARY_WEB_ROUTES],
        themeTokenSet: input.themeTokenSet,
        commandPaletteEnabled: input.commandPaletteEnabled,
        standaloneModeVerified: input.standaloneModeVerified,
        lcpMs: input.lcpMs,
        clsScore: input.clsScore,
        inpMs: input.inpMs,
        wcagCriticalViolations: input.wcagCriticalViolations,
        vitalsCompliant: budget.vitalsCompliant,
        wcagCompliant: budget.wcagCompliant,
        slaCompliant: budget.overallCompliant,
        sessionBootstrapDigest,
        degradedFallback: degraded,
      };
    },
  });
  return {
    ...handlers,
    GET: (...args: Parameters<typeof handlers.GET>) => scope.run({}, () => handlers.GET(...args)),
    POST: (...args: Parameters<typeof handlers.POST>) => scope.run({}, () => handlers.POST(...args)),
    PATCH: (...args: Parameters<typeof handlers.PATCH>) => scope.run({}, () => handlers.PATCH(...args)),
    DELETE: (...args: Parameters<typeof handlers.DELETE>) => scope.run({}, () => handlers.DELETE(...args)),
  };
}

export {
  createWebShellSessionPrismaRouteHandlers,
  evaluateWebVitalsBudget,
  PRIMARY_WEB_ROUTES,
  webShellSessionCreateSchema,
  webShellSessionUpdateSchema,
};
export type { WebShellSessionCreateInput, WebShellSessionPrismaDeps, WebShellSessionUpdateInput };
