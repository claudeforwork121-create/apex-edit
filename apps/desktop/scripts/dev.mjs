// Dev runner: Vite dev server (renderer HMR) + esbuild watch (main/preload) + Electron.
import { spawn } from "node:child_process";
import { createServer } from "vite";
import path from "node:path";
import { desktopDir } from "./engine-resolve.mjs";

const server = await createServer({ configFile: path.join(desktopDir, "vite.config.ts") });
await server.listen();
const url = server.resolvedUrls?.local[0] ?? "http://localhost:5173/";

const builder = spawn(process.execPath, [path.join(desktopDir, "scripts/build-main.mjs"), "--watch"], { stdio: "inherit" });
await new Promise((r) => setTimeout(r, 1500));

const electronBin = (await import("electron")).default;
const app = spawn(electronBin, ["."], {
  cwd: desktopDir,
  stdio: "inherit",
  env: { ...process.env, VITE_DEV_SERVER_URL: url },
});
app.on("exit", async (code) => {
  builder.kill();
  await server.close();
  process.exit(code ?? 0);
});
