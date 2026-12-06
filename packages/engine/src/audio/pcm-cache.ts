/** Range-loads conformed PCM (48 kHz stereo float32 files made by main) in 1 s chunks. */
import type { Id } from "@apex/contract";
import { mediaUrl } from "../bridge/client";
import { LruCache } from "../core/frame-cache";
import type { MediaManager } from "../media/media-manager";
import type { PcmProvider } from "./mixer";

interface PcmInfo { path: string; frames: number }

export class PcmCache implements PcmProvider {
  readonly chunkFrames: number;
  private info = new Map<Id, PcmInfo | "loading" | null>();
  private chunks = new LruCache<string, Float32Array>(256 * 1024 * 1024);
  private loading = new Set<string>();
  /** A chunk arrived (lets a waiting start() proceed). */
  onChunk: (() => void) | null = null;

  constructor(private readonly media: MediaManager, readonly sampleRate = 48000) {
    this.chunkFrames = sampleRate;
  }

  private ensureInfo(id: Id): PcmInfo | null {
    const i = this.info.get(id);
    if (i === undefined) {
      this.info.set(id, "loading");
      void this.media.conformed(id, this.sampleRate).then((c) => {
        this.info.set(id, c ? { path: c.pcmPath, frames: c.frames } : null);
        this.onChunk?.();
      }).catch(() => this.info.set(id, null));
      return null;
    }
    return i === "loading" ? null : i;
  }

  frames(id: Id): number | null { return this.ensureInfo(id)?.frames ?? null; }

  chunk(id: Id, index: number): Float32Array | null {
    if (index < 0) return null;
    const key = `${id}|${index}`;
    const hit = this.chunks.get(key);
    if (hit) return hit;
    const inf = this.ensureInfo(id);
    if (inf) this.load(id, inf, index);
    return null;
  }

  /** Warm chunks covering [fromFrame, toFrame) of an asset. */
  prefetch(id: Id, fromFrame: number, toFrame: number): void {
    const inf = this.ensureInfo(id);
    if (!inf) return;
    const a = Math.max(0, Math.floor(fromFrame / this.chunkFrames));
    const b = Math.min(Math.ceil(inf.frames / this.chunkFrames), Math.ceil(toFrame / this.chunkFrames));
    for (let i = a; i < b; i++) if (!this.chunks.has(`${id}|${i}`)) this.load(id, inf, i);
  }

  /** All chunks for the range are loaded (or the asset has no audio). */
  ready(id: Id, fromFrame: number, toFrame: number): boolean {
    const i = this.info.get(id);
    if (i === null) return true;
    if (!i || i === "loading") return false;
    const a = Math.max(0, Math.floor(fromFrame / this.chunkFrames));
    const b = Math.min(Math.ceil(i.frames / this.chunkFrames), Math.ceil(toFrame / this.chunkFrames));
    for (let k = a; k < b; k++) if (!this.chunks.has(`${id}|${k}`)) return false;
    return true;
  }

  forget(id: Id): void {
    this.info.delete(id);
    this.chunks.deleteWhere((k) => k.startsWith(`${id}|`));
  }

  private load(id: Id, inf: PcmInfo, index: number): void {
    const key = `${id}|${index}`;
    if (this.loading.has(key) || this.loading.size > 24) return;
    const startFrame = index * this.chunkFrames;
    if (startFrame >= inf.frames) return;
    const frames = Math.min(this.chunkFrames, inf.frames - startFrame);
    const b0 = startFrame * 8, b1 = b0 + frames * 8 - 1;
    this.loading.add(key);
    void fetch(mediaUrl(inf.path), { headers: { Range: `bytes=${b0}-${b1}` } })
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const buf = await r.arrayBuffer();
        // A server that ignores Range returns the whole file: slice our window out.
        const data = r.status === 206 ? new Float32Array(buf, 0, Math.floor(buf.byteLength / 4)) : new Float32Array(buf.slice(b0, b1 + 1));
        this.chunks.set(key, data, data.byteLength);
        this.onChunk?.();
      })
      .catch(() => undefined)
      .finally(() => this.loading.delete(key));
  }
}
