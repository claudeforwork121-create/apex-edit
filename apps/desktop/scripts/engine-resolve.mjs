// Decides whether to build against the real engine (packages/engine) or the stub.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const desktopDir = path.resolve(here, "..");
export const repoRoot = path.resolve(desktopDir, "../..");
const engineDir = path.join(repoRoot, "packages/engine/src");

export const useRealEngine =
  process.env.APEX_ENGINE !== "stub" && fs.existsSync(path.join(engineDir, "index.ts"));

const pick = (real, stub) => (useRealEngine && fs.existsSync(real) ? real : stub);

export const engineAliases = {
  "apex-engine": pick(path.join(engineDir, "index.ts"), path.join(repoRoot, "packages/engine-stub/src/index.ts")),
  "apex-engine-main": pick(path.join(engineDir, "main/index.ts"), path.join(desktopDir, "src/main/engine-main-stub.ts")),
  "apex-engine-preload": pick(path.join(engineDir, "preload/index.ts"), path.join(desktopDir, "src/preload/engine-preload-stub.ts")),
};
