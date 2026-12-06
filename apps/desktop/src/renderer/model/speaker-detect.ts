/** Runs speaker detection over the sequence's audio and stores the result on the media assets. */
import type { Flicks, MediaAsset, Sequence } from "@apex/contract";
import type { EmbedMessage } from "../workers/speakers.worker";
import {
  SAME_SPEAKER, clusterSpeakers, defaultSpeakerName, labelsToSegments, sourceSpans, spectralEmbedding, speechRegions, speechWindows, toSpeakerInfo,
  type Region, type SpeakerInfo,
} from "./speakers";

const SR = 16000;
let worker: Worker | null = null;
let nextId = 0;

/** WavLM speaker embeddings for windows of 16 kHz audio (worker; downloads the model once). */
export function embedVoices(audio: Float32Array, windows: Region[], onProgress: (stage: "download" | "embed", f: number) => void): Promise<Float32Array[]> {
  worker ??= new Worker(new URL("../workers/speakers.worker.ts", import.meta.url), { type: "module" });
  const id = ++nextId, w = worker;
  return new Promise((resolve, reject) => {
    const onMsg = (e: MessageEvent<EmbedMessage>) => {
      const m = e.data;
      if (m.id !== id) return;
      if (m.type === "progress") onProgress(m.stage, m.fraction);
      else { w.removeEventListener("message", onMsg); if (m.type === "result") resolve(m.embeddings); else reject(new Error(m.message)); }
    };
    w.addEventListener("message", onMsg);
    w.addEventListener("error", (e) => reject(new Error(e.message || "Speaker model failed")), { once: true });
    w.postMessage({ id, audio: audio.slice(), windows });
  });
}

export interface DetectResult { assets: Map<string, SpeakerInfo>; speakers: number; usedModel: boolean }

/**
 * Detect speakers in every asset audible in [start, end) of the sequence, clustered together so
 * one voice gets one number across clips. Falls back to the built-in spectral embedding when the
 * WavLM model can't load (offline, first run without internet).
 */
export async function detectSpeakers(
  seq: Sequence, media: MediaAsset[], start: Flicks, end: Flicks,
  getAudio: (mediaId: string, from: Flicks, to: Flicks) => Promise<Float32Array>,
  opts: { speakers?: number; onProgress?: (stage: string, f: number) => void } = {},
): Promise<DetectResult> {
  const spans = [...sourceSpans(seq, start, end)].filter(([id]) => media.find((m) => m.id === id)?.audio);
  if (!spans.length) throw new Error("No audio clips in that range.");
  // Per asset: audio, speech regions and windows (asset-local seconds from the span start).
  const parts: { id: string; from: Flicks; audio: Float32Array; regions: Region[]; windows: Region[] }[] = [];
  for (const [i, [id, [from, to]]] of spans.entries()) {
    opts.onProgress?.("Reading audio", i / spans.length);
    const audio = await getAudio(id, from, to);
    const regions = speechRegions(audio, SR);
    parts.push({ id, from, audio, regions, windows: speechWindows(regions) });
  }
  const total = parts.reduce((n, p) => n + p.windows.length, 0);
  if (!total) throw new Error("No speech found in that range.");
  // Embeddings: WavLM if it loads, else spectral.
  let embs: Float32Array[] = [], usedModel = true;
  try {
    let done = 0;
    for (const p of parts) {
      const e = await embedVoices(p.audio, p.windows, (stage, f) => opts.onProgress?.(stage === "download" ? "Downloading voice model (first time only)" : "Listening for voices", stage === "download" ? f : (done + f * p.windows.length) / total));
      embs.push(...e); done += p.windows.length;
    }
  } catch (e) {
    console.warn("speaker model unavailable, using spectral features", e);
    usedModel = false;
    embs = parts.flatMap((p) => p.windows.map((w) => spectralEmbedding(p.audio.subarray(Math.round(w.start * SR), Math.round(w.end * SR)), SR)));
  }
  const labels = clusterSpeakers(embs, { speakers: opts.speakers, sameSpeaker: usedModel ? SAME_SPEAKER.wavlm : SAME_SPEAKER.spectral });
  const count = labels.length ? Math.max(...labels) + 1 : 0;
  const names = Array.from({ length: count }, (_, i) => defaultSpeakerName(i));
  const assets = new Map<string, SpeakerInfo>();
  let o = 0;
  for (const p of parts) {
    const l = labels.slice(o, o + p.windows.length); o += p.windows.length;
    const prev = media.find((m) => m.id === p.id)?.speakers;
    assets.set(p.id, toSpeakerInfo(labelsToSegments(p.windows, l, p.regions), p.from, names.map((n, i) => prev?.names[i] ?? n), prev));
  }
  return { assets, speakers: count, usedModel };
}
