import { expect, it } from "vitest";
import { autonomousNlExecutionUpdateSchema as update } from "./autonomous_nl_ai_execution_prisma_repository";

it.each([{ hitlApproved: true }, { status: "EXECUTED" }])("rejects forged execution updates %j", (fields) => {
  expect(update.safeParse({ id: "i", expectedVersion: 1, ...fields }).success).toBe(false);
});
