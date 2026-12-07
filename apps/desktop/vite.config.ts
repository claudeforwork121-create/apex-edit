import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import fs from "node:fs";
// @ts-expect-error plain .mjs helper without types
import { engineAliases } from "./scripts/engine-resolve.mjs";

/**
 * Strict CSP for the packaged app only (Vite's dev server needs inline scripts for HMR).
 * 'unsafe-eval' is allowed (Charles, Dec 6 2026) for the KTX2/Basis texture transcoder,
 * which generates code at runtime; no remote scripts are allowed either way.
 */
const csp: Plugin = {
  name: "apex-csp",
  apply: "build",
  transformIndexHtml: (html) => html.replace(
    "<head>",
    `<head>\n    <meta http-equiv="Content-Security-Policy" content="default-src 'self' apex-media:; img-src 'self' data: blob: apex-media: https://media.sketchfab.com https://*.sketchfab.com; media-src 'self' blob: apex-media:; connect-src 'self' apex-media: blob: data: https://huggingface.co https://*.huggingface.co https://*.hf.co; script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:" />`,
  ),
};

/** Ship ONNX Runtime's wasm next to the app so speech-to-text never loads code from a CDN. */
const ortAssets: Plugin = {
  name: "apex-ort-assets",
  apply: "build",
  generateBundle() {
    const dir = path.resolve(__dirname, "../../node_modules/@huggingface/transformers/dist");
    for (const f of ["ort-wasm-simd-threaded.jsep.wasm", "ort-wasm-simd-threaded.jsep.mjs"]) {
      this.emitFile({ type: "asset", fileName: `ort/${f}`, source: fs.readFileSync(path.join(dir, f)) });
    }
  },
};

export default defineConfig({
  root: path.resolve(__dirname, "src/renderer"),
  base: "./",
  plugins: [react(), csp, ortAssets],
  resolve: { alias: { "apex-engine": (engineAliases as Record<string, string>)["apex-engine"]! } },
  build: {
    outDir: path.resolve(__dirname, "out/renderer"),
    emptyOutDir: true,
    target: "chrome130",
    sourcemap: true,
    chunkSizeWarningLimit: 4000,
  },
  server: { port: 5173, strictPort: false },
  worker: { format: "es" },
});
