import { defineConfig } from "vitest/config";
import base from "./alcalen.vitest.mjs";
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: [...base.test.include, "packages/features/calendar-subscription/lib/**/__tests__/*.test.ts"],
  },
});
