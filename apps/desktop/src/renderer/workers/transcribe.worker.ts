/// <reference lib="webworker" />
/**
 * Local speech-to-text with Whisper (transformers.js, ONNX Runtime on WebGPU,
 * falling back to WASM). The model downloads once from Hugging Face and is
 * cached; audio never leaves the computer.
 */
import { env, pipeline as rawPipeline, type AutomaticSpeechRecognitionPipeline } from "@huggingface/transformers";

// The library's overloads are too large for the type checker; call it through a narrow signature.
const pipeline = rawPipeline as unknown as (task: string, model: string, opts: Record<string, unknown>) => Promise<unknown>;

export interface TranscribeRequest { id: number; audio: Float32Array; model: string; language: string | null }
export type TranscribeMessage =
  | { id: number; type: "progress"; stage: "download" | "transcribe"; fraction: number; detail?: string }
  | { id: number; type: "result"; words: { text: string; start: number; end: number }[]; device: string }
  | { id: number; type: "error"; message: string };

const post = (m: TranscribeMessage) => (self as unknown as Worker).postMessage(m);

// Packaged app: ONNX Runtime files sit in ./ort next to index.html.
if (!import.meta.env.DEV) {
  const base = new URL("../ort/", self.location.href).href;
  (env.backends.onnx.wasm as { wasmPaths?: unknown }).wasmPaths = { wasm: `${base}ort-wasm-simd-threaded.jsep.wasm`, mjs: `${base}ort-wasm-simd-threaded.jsep.mjs` };
}
env.allowLocalModels = false;

let cached: { model: string; pipe: AutomaticSpeechRecognitionPipeline; device: string } | null = null;

async function load(id: number, model: string) {
  if (cached?.model === model) return cached;
  const files = new Map<string, { loaded: number; total: number }>();
  const progress_callback = (p: { status: string; file?: string; loaded?: number; total?: number }) => {
    if (p.status !== "progress" || !p.file) return;
    files.set(p.file, { loaded: p.loaded ?? 0, total: p.total ?? 0 });
    let a = 0, b = 0; for (const f of files.values()) { a += f.loaded; b += f.total; }
    post({ id, type: "progress", stage: "download", fraction: b ? a / b : 0, detail: p.file });
  };
  const hasGpu = !!(navigator as unknown as { gpu?: unknown }).gpu;
  let pipe: AutomaticSpeechRecognitionPipeline, device = "wasm";
  try {
    if (!hasGpu) throw new Error("no webgpu");
    pipe = await pipeline("automatic-speech-recognition", model, { device: "webgpu", dtype: { encoder_model: "fp32", decoder_model_merged: "fp32" }, progress_callback }) as AutomaticSpeechRecognitionPipeline;
    device = "webgpu";
  } catch {
    pipe = await pipeline("automatic-speech-recognition", model, { device: "wasm", dtype: "q8", progress_callback }) as AutomaticSpeechRecognitionPipeline;
  }
  cached = { model, pipe, device };
  return cached;
}

self.onmessage = async (ev: MessageEvent<TranscribeRequest>) => {
  const { id, audio, model, language } = ev.data;
  try {
    const { pipe, device } = await load(id, model);
    post({ id, type: "progress", stage: "transcribe", fraction: 0 });
    // Whisper works in 30 s windows; transcribe in chunks so progress is visible.
    const SR = 16000, CH = 30 * SR, STRIDE = 25 * SR;
    const words: { text: string; start: number; end: number }[] = [];
    for (let off = 0; off < audio.length; off += STRIDE) {
      const part = audio.subarray(off, Math.min(audio.length, off + CH));
      if (part.length < SR * 0.2) break;
      const r = await pipe(part, { return_timestamps: "word", ...(language ? { language } : {}), task: "transcribe" }) as { chunks?: { text: string; timestamp: [number, number | null] }[] };
      const t0 = off / SR, keepFrom = off === 0 ? 0 : 2.5, keepTo = off + CH >= audio.length ? Infinity : 27.5;
      for (const c of r.chunks ?? []) {
        const s = c.timestamp[0], e = c.timestamp[1] ?? s + 0.3;
        if (s < keepFrom || s >= keepTo) continue; // overlap between windows is owned by one side
        words.push({ text: c.text.trim(), start: t0 + s, end: t0 + e });
      }
      post({ id, type: "progress", stage: "transcribe", fraction: Math.min(1, (off + CH) / audio.length) });
      if (off + CH >= audio.length) break;
    }
    post({ id, type: "result", words: words.filter((w) => w.text), device });
  } catch (e) {
    post({ id, type: "error", message: e instanceof Error ? e.message : String(e) });
  }
};
