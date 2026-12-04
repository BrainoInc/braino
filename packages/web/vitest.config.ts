import tsconfigPaths from "vite-tsconfig-paths";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    include: ["app/**/*.test.ts", "app/**/__tests__/**/*.test.ts"],
    globals: false,
    globalSetup: ["../db/src/__tests__/schema-snapshot.global-setup.ts"],
    testTimeout: 30_000,
  },
});
