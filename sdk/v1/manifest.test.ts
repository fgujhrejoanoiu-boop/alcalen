import { expect, it } from "vitest";
import { buildSdkCodegenManifest, sdkV1CreateSchema } from "./sdk_v1_prisma_repository";

const base = {
  sdkLanguage: "typescript",
  schemaSpecId: "sdk",
  apiKeyScopes: ["events:read"],
  embed: { origin: "https://booking.example.com", gzippedBytes: 25000, clsScore: 0 },
};
const build = (input: unknown) =>
  buildSdkCodegenManifest(sdkV1CreateSchema.parse(input), "tenant", "test-key", false);
it("rejects wildcard, userinfo, paths, non-TLS, query and fragment origins", () => {
  for (const origin of [
    "https://*.example.com",
    "https://user@example.com",
    "https://booking.example.com/app",
    "http://booking.example.com",
    "https://a.com?redirect=1",
    "https://a.com#link",
  ]) {
    expect(sdkV1CreateSchema.safeParse({ ...base, embed: { ...base.embed, origin } }).success).toBe(false);
  }
});
it("authenticates the origin and the performance budget in the manifest", () => {
  const a = build(base);
  const b = build({ ...base, embed: { ...base.embed, origin: "https://docs.example.com" } });
  expect(a.schemaManifestDigest).not.toBe(b.schemaManifestDigest);
  expect(a.embedBudgetMet).toBe(true);
  expect(build({ ...base, embed: { ...base.embed, gzippedBytes: 25600 } }).embedBudgetMet).toBe(false);
  expect(build({ ...base, embed: { ...base.embed, clsScore: 0.01 } }).embedBudgetMet).toBe(false);
});
it("rejects unsupported protocols and permission wildcards", () => {
  expect(sdkV1CreateSchema.safeParse({ ...base, protocol: "xml" }).success).toBe(false);
  expect(sdkV1CreateSchema.safeParse({ ...base, apiKeyScopes: ["*:*"] }).success).toBe(false);
});
