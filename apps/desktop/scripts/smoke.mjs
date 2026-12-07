// Builds nothing; launches the built app with the scripted UI pass and reports errors.
// Usage: npm run build && npm run smoke   (Linux CI wraps it in xvfb-run)
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { desktopDir } from "./engine-resolve.mjs";

const outDir = process.env.APEX_SMOKE_OUT ?? path.join(os.tmpdir(), "apex-smoke");
fs.rmSync(outDir, { recursive: true, force: true });
const electronBin = (await import("electron")).default;
const r = spawnSync(electronBin, [".", "--no-sandbox"], {
  cwd: desktopDir, stdio: "inherit", timeout: 360_000,
  env: { ...process.env, APEX_SMOKE: outDir, APEX_SMOKE_SCRIPT: path.join(desktopDir, "test/smoke/steps.json"),
    APEX_SKETCHFAB_MOCK: path.join(desktopDir, "test/smoke/sketchfab-fixture.json"), APEX_SKETCHFAB_MOCK_MODEL: path.join(desktopDir, "../../packages/engine/test/fixtures/RobotExpressive.glb") },
});
const errorsFile = path.join(outDir, "errors.json");
const errors = fs.existsSync(errorsFile) ? JSON.parse(fs.readFileSync(errorsFile, "utf8")) : ["smoke test produced no result (app crashed or timed out)"];
console.log(`[smoke] screenshots in ${outDir}`);
if (errors.length || r.status !== 0) {
  console.error(`[smoke] FAILED (${errors.length} error(s)):\n` + errors.map((e) => `  - ${e}`).join("\n"));
  process.exit(1);
}
console.log("[smoke] passed with zero console errors");
