import { type PrismaClient, prisma } from "@calcom/prisma";
import { runtimeEnv } from "./alcalen-env";

let registered: PrismaClient | undefined;

function registerGlobalAlcalenPrismaClient(client: PrismaClient): void {
  registered = client;
}

function resetGlobalAlcalenPrismaClientForTests(): void {
  registered = undefined;
}

function hasDatabaseUrlConfigured(): boolean {
  return Boolean(runtimeEnv.DATABASE_URL?.trim());
}

function resolveDefaultAlcalenPrismaClient(): PrismaClient {
  if (registered) return registered;
  if (!hasDatabaseUrlConfigured()) throw new Error("Alcalen requires DATABASE_URL");
  return prisma;
}

export {
  hasDatabaseUrlConfigured,
  registerGlobalAlcalenPrismaClient,
  resetGlobalAlcalenPrismaClientForTests,
  resolveDefaultAlcalenPrismaClient,
};
