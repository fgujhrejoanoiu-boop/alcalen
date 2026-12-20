import { type AlcalenAuthPrismaClient, createDbAlcalenAuthResolver } from "./alcalen-db-auth";
import { loadAlcalenEnv } from "./alcalen-env";
import { resolveDefaultAlcalenPrismaClient } from "./alcalen-prisma-bootstrap";
import { TenantCircuitBreaker, TenantTokenBucketLimiter } from "./alcalen-resilience";

interface AlcalenSingleFeatureSharedDeps<TPrisma> {
  prisma: TPrisma;
  resolveAuth: ReturnType<typeof createDbAlcalenAuthResolver>;
  signingSecret: string;
  circuitBreaker: TenantCircuitBreaker;
  rateLimiter: TenantTokenBucketLimiter;
}

const handlerCache = new Map<string, unknown>();

function getRuntimeEnv(): Record<string, string | undefined> {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return proc?.env ?? {};
}

function getSingleFeatureRouteHandlers<TPrisma, THandlers>(
  featureKey: string,
  factory: (deps: AlcalenSingleFeatureSharedDeps<TPrisma>) => THandlers
): THandlers {
  const cached = handlerCache.get(featureKey);
  if (cached !== undefined) {
    return cached as THandlers;
  }
  const prisma = resolveDefaultAlcalenPrismaClient<AlcalenAuthPrismaClient & TPrisma>(featureKey);
  const env = loadAlcalenEnv(getRuntimeEnv());
  const resolveAuth = createDbAlcalenAuthResolver({
    prisma,
    signingSecret: env.ALCALEN_SIGNING_SECRET,
  });
  const circuitBreaker = new TenantCircuitBreaker(
    env.ALCALEN_CIRCUIT_FAILURE_THRESHOLD,
    env.ALCALEN_CIRCUIT_WINDOW_MS
  );
  const rateLimiter = new TenantTokenBucketLimiter(
    env.ALCALEN_DEFAULT_RATE_LIMIT_RPM,
    Math.max(1, env.ALCALEN_DEFAULT_RATE_LIMIT_RPM / 60)
  );
  const built = factory({
    prisma,
    resolveAuth,
    signingSecret: env.ALCALEN_SIGNING_SECRET,
    circuitBreaker,
    rateLimiter,
  });
  handlerCache.set(featureKey, built);
  return built;
}

function resetSingleFeatureRouteHandlersForTests(): void {
  handlerCache.clear();
}

export { getSingleFeatureRouteHandlers, resetSingleFeatureRouteHandlersForTests };
export type { AlcalenSingleFeatureSharedDeps };
