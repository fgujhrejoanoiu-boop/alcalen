import type { PrismaTransaction } from "@calcom/prisma";
import { createDbAlcalenAuthResolver } from "./alcalen-db-auth";
import { loadAlcalenEnv, runtimeEnv } from "./alcalen-env";
import { resolveDefaultAlcalenPrismaClient } from "./alcalen-prisma-bootstrap";
import { TenantCircuitBreaker, TenantTokenBucketLimiter } from "./alcalen-resilience";
import { type ReserveCreate, unavailable } from "./alcalen-route-handler";

interface AlcalenSingleFeatureSharedDeps<TPrisma> {
  prisma: TPrisma;
  transaction?: PrismaTransaction;
  resolveAuth: ReturnType<typeof createDbAlcalenAuthResolver>;
  signingSecret: string;
  circuitBreaker: TenantCircuitBreaker;
  rateLimiter: TenantTokenBucketLimiter;
}

type Method = "GET" | "POST" | "PATCH" | "DELETE";
type Routes = Record<Method, (request: Request, reserve?: ReserveCreate) => Promise<Response>>;

const handlerCache = new Map<string, Routes>();

// A handled error inside an interactive transaction must also roll it back.
class Rollback extends Error {
  constructor(readonly response: Response) {
    super("Alcalen operation rejected");
  }
}

function getSingleFeatureRouteHandlers<TPrisma>(
  featureKey: string,
  factory: (deps: AlcalenSingleFeatureSharedDeps<TPrisma>) => Routes
): Routes {
  const cached = handlerCache.get(featureKey);
  if (cached) return cached;
  let shared: Omit<AlcalenSingleFeatureSharedDeps<TPrisma>, "prisma"> | undefined;
  async function run(method: Method, request: Request): Promise<Response> {
    try {
      const prisma = resolveDefaultAlcalenPrismaClient();
      if (!shared) {
        const env = loadAlcalenEnv(runtimeEnv);
        const signingSecret = env.ALCALEN_SIGNING_SECRET;
        shared = {
          resolveAuth: createDbAlcalenAuthResolver({
            prisma,
            signingSecret,
            sessionSecret: runtimeEnv.NEXTAUTH_SECRET,
            apiKeyPrefix: runtimeEnv.API_KEY_PREFIX,
          }),
          signingSecret,
          circuitBreaker: new TenantCircuitBreaker(
            env.ALCALEN_CIRCUIT_FAILURE_THRESHOLD,
            env.ALCALEN_CIRCUIT_WINDOW_MS
          ),
          rateLimiter: new TenantTokenBucketLimiter(
            env.ALCALEN_DEFAULT_RATE_LIMIT_RPM,
            env.ALCALEN_DEFAULT_RATE_LIMIT_RPM / 60
          ),
        };
      }
      const deps = shared;
      if (method === "GET") {
        return await factory({ ...deps, prisma: prisma as TPrisma }).GET(request);
      }

      return await prisma.$transaction(
        async (tx) => {
          const handlers = factory({ ...deps, prisma: tx as TPrisma, transaction: tx });
          const reserve: ReserveCreate = async (tenantId, idempotencyKey, requestHash) => {
            const key = { tenantId, featureKey, idempotencyKey };
            await tx.alcalenCreateReceipt.createMany({
              data: [{ ...key, requestHash }],
              skipDuplicates: true,
            });
            const row = await tx.alcalenCreateReceipt.findUniqueOrThrow({
              where: { tenantId_featureKey_idempotencyKey: key },
              select: { requestHash: true },
            });
            return row.requestHash === requestHash;
          };
          const response = await handlers[method](request, reserve);
          if (!response.ok) throw new Rollback(response);
          return response;
        },
        { maxWait: 1500, timeout: 5000 }
      );
    } catch (error) {
      if (error instanceof Rollback) return error.response;
      return unavailable(request);
    }
  }
  const handlers: Routes = {
    GET: (req) => run("GET", req),
    POST: (req) => run("POST", req),
    PATCH: (req) => run("PATCH", req),
    DELETE: (req) => run("DELETE", req),
  };
  handlerCache.set(featureKey, handlers);
  return handlers;
}

function resetSingleFeatureRouteHandlersForTests(): void {
  handlerCache.clear();
}

export { getSingleFeatureRouteHandlers, resetSingleFeatureRouteHandlersForTests };
export type { AlcalenSingleFeatureSharedDeps };
