// Usage: node run-check.mjs <entry.ts> [timeoutMs]  — bundles the entry, runs it in headless Chrome, prints window.__result
import { build } from "esbuild";
import puppeteer from "puppeteer-core";
import fs from "node:fs";
import path from "node:path";
import { serve } from "./serve.mjs";
const entry = process.argv[2];
const timeout = Number(process.argv[3] || 60000);
const www = new URL("./www", import.meta.url).pathname; fs.mkdirSync(www, { recursive: true });
const urlPlugin = { name: "url", setup(b) {
  b.onResolve({ filter: /\?(worker&)?url$/ }, async (a) => {
    const r = await b.resolve(a.path.replace(/\?(worker&)?url$/, ""), { resolveDir: a.resolveDir, kind: a.kind });
    return { path: r.path, namespace: "asset-url" };
  });
  b.onLoad({ filter: /.*/, namespace: "asset-url" }, async (a) => {
    let name = path.basename(a.path);
    if (/\.ts$/.test(name)) { // TS workers: bundle like Vite's ?worker&url
      name = name.replace(/\.ts$/, ".js");
      // Workers can pull in their own ?url assets (the CAD worker's OpenCascade wasm).
      await build({ entryPoints: [a.path], bundle: true, format: "esm", outfile: `${www}/${name}`, target: "chrome130", logLevel: "error", define: { "import.meta.env": "{}" }, plugins: [urlPlugin], external: ["fs", "path", "crypto", "node:module"] });
    } else fs.copyFileSync(a.path, `${www}/${name}`);
    return { contents: `export default ${JSON.stringify("/" + name)};`, loader: "js" };
  });
} };
await build({ entryPoints: [entry], bundle: true, format: "esm", outfile: `${www}/check.js`, target: "chrome130", logLevel: "error", loader: { ".wasm": "file" }, define: { "import.meta.env": "{}" }, plugins: [urlPlugin], external: ["fs", "path", "crypto", "node:module"] });
fs.writeFileSync(`${www}/check.html`, '<!doctype html><head><link rel="icon" href="data:,"></head><body><canvas id="c" width="640" height="360"></canvas><script type="module" src="check.js"></script></body>');
const { server, url } = await serve(www);
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: true,
  args: ["--no-sandbox", "--enable-unsafe-webgpu", "--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--enable-features=Vulkan,WebGPU", "--ignore-gpu-blocklist", "--autoplay-policy=no-user-gesture-required"] });
const page = await browser.newPage();
const logs = [];
page.on("console", (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}`));
page.on("response", (r) => { if (r.status() >= 400) logs.push(`[http ${r.status()}] ${r.url()}`); });
await page.goto(`${url}/check.html${process.env.GL ? "?gl" : process.env.QS ? "?" + process.env.QS : ""}${process.env.HASH ? "#" + process.env.HASH : ""}`);
let result = null;
const t0 = Date.now();
while (Date.now() - t0 < timeout) { result = await page.evaluate(() => window.__result ?? null); if (result) break; await new Promise((r) => setTimeout(r, 200)); }
if (!result) result = { timeout: true, progress: await page.evaluate(() => window.__progress ?? null) };
console.log(JSON.stringify(result, null, 1));
if (logs.length) console.log("--- console ---\n" + logs.slice(0, 60).join("\n"));
await browser.close(); server.close();
