import { createRequire } from "node:module";

let globalRegisteredPrisma: unknown | null = null;
let cachedDefaultPrisma: unknown | null = null;

function registerGlobalAlcalenPrismaClient(prisma: unknown): void {
  globalRegisteredPrisma = prisma;
}

function resetGlobalAlcalenPrismaClientForTests(): void {
  globalRegisteredPrisma = null;
  cachedDefaultPrisma = null;
}

function hasDatabaseUrlConfigured(): boolean {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  const url = proc?.env?.DATABASE_URL ?? proc?.env?.DATABASE_DIRECT_URL;
  return typeof url === "string" && url.trim().length > 0;
}

function loadCalcomPrismaSingleton(): unknown | null {
  if (cachedDefaultPrisma) {
    return cachedDefaultPrisma;
  }
  if (!hasDatabaseUrlConfigured()) {
    return null;
  }
  try {
    const req = createRequire(import.meta.url);
    const mod = req("../../../../../../packages/prisma/index") as {
      default?: unknown;
      prisma?: unknown;
    };
    const candidate = mod.prisma ?? mod.default ?? null;
    if (candidate) {
      cachedDefaultPrisma = candidate;
      return candidate;
    }
  } catch {
    return null;
  }
  return null;
}

function resolveDefaultAlcalenPrismaClient<T>(batchLabel: string): T {
  if (globalRegisteredPrisma) {
    return globalRegisteredPrisma as T;
  }
  const autoClient = loadCalcomPrismaSingleton();
  if (autoClient) {
    return autoClient as T;
  }
  throw new Error(
    `Alcalen ${batchLabel} PrismaClient is not registered and DATABASE_URL/@calcom/prisma auto-bootstrap is unavailable. Set DATABASE_URL in production or call registerGlobalAlcalenPrismaClient(prisma) / registerAlcalen${batchLabel.replace(/\s+/g, "")}PrismaClient(prisma).`
  );
}

export {
  hasDatabaseUrlConfigured,
  registerGlobalAlcalenPrismaClient,
  resetGlobalAlcalenPrismaClientForTests,
  resolveDefaultAlcalenPrismaClient,
};
