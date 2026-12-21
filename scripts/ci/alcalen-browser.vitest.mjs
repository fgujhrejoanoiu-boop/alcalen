import { defineConfig } from "vitest/config";

export default defineConfig({
  esbuild: { jsx: "automatic" },
  test: {
    environment: "node",
    maxWorkers: 2,
    include: ["apps/web/playwright/alcalen/*.browser.ts"],
    testTimeout: 45000,
    hookTimeout: 30000,
  },
});
