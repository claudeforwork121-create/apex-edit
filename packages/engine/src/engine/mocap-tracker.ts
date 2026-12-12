/**
 * Motion capture tracker in the renderer (stage 1: body). The runtime's two WebAssembly files and
 * the pose model are downloaded once by the main process into the app's data folder (see
 * main/mocap-models.ts) and loaded from there, so tracking works offline after the first use.
 * Frames come from the engine's exact source decoder at about 720p; tracks are cached per asset
 * and range (memory, then IndexedDB) so changing a setting only re-solves.
 */
import type { DepthModel, MocapEngineState, MocapService, PoseLandmarks, PoseTrack } from "@apex/contract";
import { parseDepthModel } from "@apex/contract";
import type { EngineBridge, MocapEngineStatus } from "../bridge/channels";
import { mediaUrl } from "../bridge/client";

/** The part of @mediapipe/tasks-vision this file uses (loaded on first track). */
interface Landmark { x: number; y: number; z: number; visibility?: number }
interface PoseLandmarkerLike {
  detectForVideo(frame: ImageBitmap, timestampMs: number): { landmarks: Landmark[][]; worldLandmarks: Landmark[][] };
  close(): void;
}

const DB = "apex-mocap-tracks";
const TRACK_HEIGHT = 720;

function idb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((res) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore("tracks");
    r.onsuccess = () => res(r.result);
    r.onerror = () => res(null);
  });
}
async function idbGet(key: string): Promise<PoseTrack | null> {
  const db = await idb(); if (!db) return null;
  return new Promise((res) => { const q = db.transaction("tracks").objectStore("tracks").get(key); q.onsuccess = () => res((q.result as PoseTrack) ?? null); q.onerror = () => res(null); });
}
async function idbPut(key: string, v: PoseTrack): Promise<void> {
  const db = await idb(); if (!db) return;
  await new Promise<void>((res) => { const tx = db.transaction("tracks", "readwrite"); tx.objectStore("tracks").put(v, key); tx.oncomplete = () => res(); tx.onerror = () => res(); });
}

export function createMocapService(bridge: EngineBridge | null, sourceFrame: (mediaId: string, seconds: number, maxHeight: number) => Promise<ImageBitmap>): MocapService {
  const mem = new Map<string, PoseTrack>();
  let landmarker: Promise<{ lm: PoseLandmarkerLike; device: string }> | null = null;
  const need = (): EngineBridge => { if (!bridge) throw new Error("Motion capture needs the desktop app."); return bridge; };
  const toState = (s: MocapEngineStatus): MocapEngineState => ({ installed: s.installed, downloading: s.downloading, version: s.version, downloadBytes: s.downloadBytes });

  async function load(): Promise<{ lm: PoseLandmarkerLike; device: string }> {
    const st = await need().invoke("apex-engine:mocap-status");
    if (!st.installed) throw new Error("Download the motion capture engine first.");
    const base = (name: string) => mediaUrl(`${st.dir}/${name}`);
    const vision = await import("@mediapipe/tasks-vision");
    const fileset = { wasmLoaderPath: base("vision_wasm_internal.js"), wasmBinaryPath: base("vision_wasm_internal.wasm") };
    const make = (delegate: "GPU" | "CPU") => vision.PoseLandmarker.createFromOptions(fileset, { baseOptions: { modelAssetPath: base("pose_landmarker_heavy.task"), delegate }, runningMode: "VIDEO", numPoses: 2, minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5 });
    try { return { lm: (await make("GPU")) as unknown as PoseLandmarkerLike, device: "GPU" }; }
    catch { return { lm: (await make("CPU")) as unknown as PoseLandmarkerLike, device: "CPU" }; }
  }

  let depth: Promise<DepthModel | null> | null = null;
  return {
    depthModel() {
      depth ??= (async () => {
        const st = await need().invoke("apex-engine:mocap-status");
        if (!st.depthPath) return null;
        const res = await fetch(mediaUrl(st.depthPath)); if (!res.ok) return null;
        return parseDepthModel(new Uint8Array(await res.arrayBuffer()));
      })().catch(() => { depth = null; return null; });
      return depth;
    },
    async status() { return toState(await need().invoke("apex-engine:mocap-status")); },
    async install(onProgress) {
      const off = onProgress ? need().onEvent((e) => { if (e.type === "mocap-download") onProgress(e.received, e.total); }) : () => undefined;
      try { await need().invoke("apex-engine:mocap-install"); } finally { off(); }
    },
    async remove() {
      if (landmarker) { try { (await landmarker).lm.close(); } catch { /* already gone */ } landmarker = null; }
      depth = null;
      await need().invoke("apex-engine:mocap-remove");
    },
    async track(mediaId, { start, end, fps, signal, onProgress }) {
      const key = `${mediaId}|${start.toFixed(3)}|${end.toFixed(3)}|${fps}|heavy`;
      const hit = mem.get(key) ?? (await idbGet(key));
      if (hit) { mem.set(key, hit); onProgress?.(1, hit.speed?.fps ?? 0); return hit; }
      landmarker ??= load().catch((e) => { landmarker = null; throw e; });
      const { lm, device } = await landmarker;
      const n = Math.max(1, Math.round((end - start) * fps));
      const frames: PoseTrack["frames"] = []; let w = 0, h = 0, decodeMs = 0, trackMs = 0;
      // Timestamps must only go forward within one landmarker: continue after the last call.
      const t0 = performance.now();
      for (let i = 0; i < n; i++) {
        if (signal?.aborted) throw new DOMException("Tracking stopped", "AbortError");
        const a = performance.now();
        const bmp = await sourceFrame(mediaId, start + i / fps, TRACK_HEIGHT);
        const b = performance.now(); w = bmp.width; h = bmp.height;
        const r = lm.detectForVideo(bmp, t0 + (i * 1000) / fps + 1);
        bmp.close();
        trackMs += performance.now() - b; decodeMs += b - a;
        const poses: PoseLandmarks[] = r.landmarks.map((im, k) => ({
          image: im.flatMap((p) => [p.x, p.y, p.z]),
          world: (r.worldLandmarks[k] ?? []).flatMap((p) => [p.x, p.y, p.z]),
          vis: im.map((p) => p.visibility ?? 1),
        }));
        frames.push({ t: i / fps, poses });
        if (i % 5 === 4 || i === n - 1) onProgress?.((i + 1) / n, ((i + 1) * 1000) / (decodeMs + trackMs));
      }
      const track: PoseTrack = { version: 1, fps, width: w, height: h, start, model: "heavy", frames, speed: { fps: (n * 1000) / (decodeMs + trackMs), device, decodeMs: decodeMs / n, trackMs: trackMs / n } };
      mem.set(key, track); void idbPut(key, track);
      return track;
    },
  };
}

