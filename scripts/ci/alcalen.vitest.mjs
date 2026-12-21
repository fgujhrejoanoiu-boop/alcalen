import { defineConfig } from "vitest/config";

export default defineConfig({
  esbuild: { jsx: "automatic" },
  test: {
    environment: "node",
    maxWorkers: 2,
    include: [
      "scripts/ci/**/*.test.ts",
      "scripts/ci/**/*.integration-test.ts",
      "apps/api/v2/src/modules/alcalen/**/*.test.ts",
      "apps/web/components/alcalen/**/*.test.{ts,tsx}",
      "apps/web/app/api/v2/alcalen/**/*.test.ts",
      "apps/web/app/(use-page-wrapper)/alcalen/**/*.test.{ts,tsx}",
      "apps/web/src/shell/**/*.test.ts",
      "apps/desktop/src/delta_sync_worker/**/*.test.ts",
      "packages/platform-adapter/src/p1_bridge/**/*.test.ts",
      "{agents,ai,analytics,api,auth,billing,ci,collab,comms,core,db,deploy,enterprise,export,flags,infra,ingest,integrations,media,mobile,plugins,sdk,search,security,specs,telemetry,tests/ci-suite,ux,voice}/**/*.test.{ts,tsx}",
    ],
  },
});
