/** UI-side client for the speech-to-text worker. */
import type { TranscribeMessage } from "../workers/transcribe.worker";

export const WHISPER_MODELS = [
  { id: "onnx-community/whisper-base", label: "Fast (Whisper base, ~150 MB)" },
  { id: "onnx-community/whisper-small", label: "Accurate (Whisper small, ~500 MB)" },
  { id: "onnx-community/whisper-large-v3-turbo", label: "Best (Whisper large v3 turbo, ~1.6 GB)" },
];

let worker: Worker | null = null;
let nextId = 0;

export function transcribe(audio: Float32Array, model: string, language: string | null, onProgress: (stage: "download" | "transcribe", fraction: number) => void): Promise<{ words: { text: string; start: number; end: number }[]; device: string }> {
  worker ??= new Worker(new URL("../workers/transcribe.worker.ts", import.meta.url), { type: "module" });
  const id = ++nextId, w = worker;
  return new Promise((resolve, reject) => {
    const onMsg = (e: MessageEvent<TranscribeMessage>) => {
      const m = e.data;
      if (m.id !== id) return;
      if (m.type === "progress") onProgress(m.stage, m.fraction);
      else { w.removeEventListener("message", onMsg); if (m.type === "result") resolve(m); else reject(new Error(m.message)); }
    };
    w.addEventListener("message", onMsg);
    w.addEventListener("error", (e) => reject(new Error(e.message || "Speech-to-text worker failed")), { once: true });
    w.postMessage({ id, audio, model, language }, [audio.buffer]);
  });
}
