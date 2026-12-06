/// <reference lib="webworker" />
/**
 * Speaker embeddings with WavLM (Xenova/wavlm-base-plus-sv, x-vector head) in transformers.js.
 * The model downloads once from Hugging Face and is cached; audio stays on this computer.
 */
import { env, AutoProcessor, WavLMForXVector } from "@huggingface/transformers";

export interface EmbedRequest { id: number; audio: Float32Array; windows: { start: number; end: number }[] } // 16 kHz, seconds
export type EmbedMessage =
  | { id: number; type: "progress"; stage: "download" | "embed"; fraction: number }
  | { id: number; type: "result"; embeddings: Float32Array[]; device: string }
  | { id: number; type: "error"; message: string };

const MODEL = "Xenova/wavlm-base-plus-sv";
const post = (m: EmbedMessage, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);

if (!import.meta.env.DEV) {
  const base = new URL("../ort/", self.location.href).href;
  (env.backends.onnx.wasm as { wasmPaths?: unknown }).wasmPaths = { wasm: `${base}ort-wasm-simd-threaded.jsep.wasm`, mjs: `${base}ort-wasm-simd-threaded.jsep.mjs` };
}
env.allowLocalModels = false;

type Processor = (audio: Float32Array) => Promise<Record<string, unknown>>;
type Model = (inputs: Record<string, unknown>) => Promise<{ embeddings: { data: Float32Array } }>;
let cached: { processor: Processor; model: Model; device: string } | null = null;

async function load(id: number) {
  if (cached) return cached;
  const files = new Map<string, { loaded: number; total: number }>();
  const progress_callback = (p: { status: string; file?: string; loaded?: number; total?: number }) => {
    if (p.status !== "progress" || !p.file) return;
    files.set(p.file, { loaded: p.loaded ?? 0, total: p.total ?? 0 });
    let a = 0, b = 0; for (const f of files.values()) { a += f.loaded; b += f.total; }
    post({ id, type: "progress", stage: "download", fraction: b ? a / b : 0 });
  };
  const processor = await (AutoProcessor as unknown as { from_pretrained(m: string, o: object): Promise<Processor> }).from_pretrained(MODEL, { progress_callback });
  const fromPretrained = (WavLMForXVector as unknown as { from_pretrained(m: string, o: object): Promise<Model> }).from_pretrained.bind(WavLMForXVector);
  let model: Model, device = "wasm";
  try {
    if (!(navigator as unknown as { gpu?: unknown }).gpu) throw new Error("no webgpu");
    model = await fromPretrained(MODEL, { device: "webgpu", dtype: "fp32", progress_callback });
    device = "webgpu";
  } catch {
    model = await fromPretrained(MODEL, { device: "wasm", dtype: "fp32", progress_callback });
  }
  cached = { processor, model, device };
  return cached;
}

self.onmessage = async (ev: MessageEvent<EmbedRequest>) => {
  const { id, audio, windows } = ev.data;
  try {
    const { processor, model, device } = await load(id);
    const out: Float32Array[] = [];
    for (const [i, w] of windows.entries()) {
      const part = audio.slice(Math.round(w.start * 16000), Math.round(w.end * 16000));
      const { embeddings } = await model(await processor(part));
      out.push(Float32Array.from(embeddings.data));
      if (i % 4 === 0) post({ id, type: "progress", stage: "embed", fraction: (i + 1) / windows.length });
    }
    post({ id, type: "result", embeddings: out, device }, out.map((e) => e.buffer));
  } catch (e) {
    post({ id, type: "error", message: e instanceof Error ? e.message : String(e) });
  }
};
