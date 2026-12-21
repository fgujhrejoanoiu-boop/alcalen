import { expect, it } from "vitest";
import { embeddableSdkCreateSchema as create } from "./embeddable_sdk_prisma_repository";

const valid = {
  brandSlug: "meridian-health",
  allowedOrigins: ["https://book.meridian.example", "https://portal.meridian.example"],
  webhookUrl: "https://hooks.meridian.example/alcalen/sdk",
  retryMaxAttempts: 5,
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { allowedOrigins: ["http://bad.invalid"] },
  { allowedOrigins: ["https://app.example/path"] },
  { allowedOrigins: ["https://127.0.0.1"] },
  { allowedOrigins: ["https://a.example", "https://a.example"] },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
