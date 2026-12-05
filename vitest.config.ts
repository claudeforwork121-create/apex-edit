import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "apex-engine": path.resolve(__dirname, "packages/engine-stub/src/index.ts") } },
  test: { include: ["packages/**/test/**/*.test.ts", "apps/**/test/**/*.test.ts"], environment: "node" },
});
