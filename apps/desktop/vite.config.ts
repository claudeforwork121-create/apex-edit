import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
// @ts-expect-error plain .mjs helper without types
import { engineAliases } from "./scripts/engine-resolve.mjs";

/** Strict CSP for the packaged app only (Vite's dev server needs inline scripts for HMR). */
const csp: Plugin = {
  name: "apex-csp",
  apply: "build",
  transformIndexHtml: (html) => html.replace(
    "<head>",
    `<head>\n    <meta http-equiv="Content-Security-Policy" content="default-src 'self' apex-media:; img-src 'self' data: blob: apex-media:; media-src 'self' blob: apex-media:; connect-src 'self' apex-media: blob: data:; script-src 'self' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:" />`,
  ),
};

export default defineConfig({
  root: path.resolve(__dirname, "src/renderer"),
  base: "./",
  plugins: [react(), csp],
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
