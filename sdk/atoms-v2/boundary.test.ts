import { expect, it } from "vitest";
import { atomsSdkV2CreateSchema as create } from "./atoms_sdk_v2_prisma_repository";

const valid = {
  atomId: "booker-slot-picker-v2",
  renderMode: "web_component_shadow_dom",
  allowedOrigin: "https://booking.customer.example",
  themeTokens: { "--alcalen-primary": "#0f172a", "--alcalen-radius": "8px" },
  gzippedBytes: 18400,
  clsScore: 0,
  atomNodes: ["host-shell", "shadow-root", "slot-grid", "confirm-cta"],
  atomEdges: [
    { from: "host-shell", to: "shadow-root" },
    { from: "shadow-root", to: "slot-grid" },
    { from: "slot-grid", to: "confirm-cta" },
  ],
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { allowedOrigin: "https://booking.example/path" },
  { allowedOrigin: "https://partner@booking.example" },
  { themeTokens: { "--bg": "url(https://foreign.invalid)" } },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
