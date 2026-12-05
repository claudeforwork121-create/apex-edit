import { build, context } from "esbuild";
import path from "node:path";
import { desktopDir, engineAliases, useRealEngine } from "./engine-resolve.mjs";

const watch = process.argv.includes("--watch");
const common = {
  bundle: true,
  platform: "node",
  target: "node20",
  format: "cjs",
  sourcemap: true,
  external: ["electron"],
  alias: { "apex-engine-main": engineAliases["apex-engine-main"], "apex-engine-preload": engineAliases["apex-engine-preload"] },
  logLevel: "info",
};
const entries = [
  { ...common, entryPoints: [path.join(desktopDir, "src/main/main.ts")], outfile: path.join(desktopDir, "out/main/main.cjs") },
  { ...common, entryPoints: [path.join(desktopDir, "src/preload/preload.ts")], outfile: path.join(desktopDir, "out/preload/preload.cjs") },
];
console.log(`[build-main] engine: ${useRealEngine ? "REAL (packages/engine)" : "STUB"}`);
if (watch) {
  for (const e of entries) await (await context(e)).watch();
} else {
  await Promise.all(entries.map((e) => build(e)));
}
