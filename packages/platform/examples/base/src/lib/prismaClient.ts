import process from "node:process";
import { PrismaClient } from "../../prisma/generated/client";

const prismaClientSingleton = () => {
  return new PrismaClient();
};

declare global {
  // eslint-disable-next-line no-var
  var platformDemoPrisma: undefined | ReturnType<typeof prismaClientSingleton>;
}

const prisma = globalThis.platformDemoPrisma ?? prismaClientSingleton();

if (process.env.NODE_ENV !== "production") globalThis.platformDemoPrisma = prisma;

export default prisma;
