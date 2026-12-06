/**
 * Decoders for timeline clips, one per clip (so cuts between two parts of the
 * same file never stall on a seek: the next clip's decoder is primed ahead).
 */
import { FLICKS_PER_SECOND, type Flicks, type Id, type MediaClip } from "@apex/contract";
import type { DecodedFrame } from "../media/video-source";
import type { MediaManager, OpenedVideo } from "../media/media-manager";

export const flicksToUs = (f: Flicks): number => (f * 1e6) / FLICKS_PER_SECOND;

export interface PoolEntry {
  key: string;
  clipId: Id;
  mediaId: Id;
  state: "opening" | "ready" | "failed";
  video: OpenedVideo | null;
  opened: Promise<OpenedVideo | null>;
  retryAt: number;
  lastUsed: number;
}

export interface FrameLookup {
  frame: DecodedFrame<VideoFrame> | null;
  /** The frame is not the exact one for the requested time. */
  approximate: boolean;
  pending: boolean;
}

export class SourcePool {
  private entries = new Map<string, PoolEntry>();
  private warnedDecode = new Set<Id>();

  constructor(
    private readonly media: MediaManager,
    private readonly purpose: "program" | "offline",
    private readonly maxOpen: number,
    /** A source finished opening (paused players re-render). */
    private readonly onReady: () => void,
    private readonly onDecodeError: (mediaId: Id, e: Error) => void,
  ) {}

  get size(): number { return this.entries.size; }

  keyOf(clip: MediaClip): string { return `${clip.id}|${clip.mediaId}`; }

  entry(clip: MediaClip, now = performance.now()): PoolEntry {
    const key = this.keyOf(clip);
    let e = this.entries.get(key);
    if (e && e.state === "failed" && now >= e.retryAt) {
      this.entries.delete(key);
      e = undefined;
    }
    if (!e) {
      const opened = this.media.openVideo(clip.mediaId, this.purpose).catch(() => null);
      const fresh: PoolEntry = { key, clipId: clip.id, mediaId: clip.mediaId, state: "opening", video: null, opened, retryAt: 0, lastUsed: now };
      e = fresh;
      this.entries.set(key, fresh);
      void opened.then((v) => {
        if (this.entries.get(key) !== fresh) { v?.source.close(); return; }
        if (!v) { fresh.state = "failed"; fresh.retryAt = performance.now() + 3000; this.onReady(); return; }
        fresh.video = v;
        fresh.state = "ready";
        v.source.onError = (err) => {
          if (!this.warnedDecode.has(clip.mediaId)) { this.warnedDecode.add(clip.mediaId); this.onDecodeError(clip.mediaId, err); }
        };
        this.onReady();
        this.enforceLimit();
      });
    }
    e.lastUsed = now;
    return e;
  }

  /** Non-blocking lookup for preview: exact frame, else a nearby stale one, else pending. */
  lookup(clip: MediaClip, sourceTime: Flicks, rate: number, maxLagUs: number): FrameLookup {
    const e = this.entry(clip);
    if (e.state === "failed") return { frame: null, approximate: false, pending: false };
    if (e.state !== "ready" || !e.video) return { frame: null, approximate: false, pending: true };
    const src = e.video.source;
    const us = flicksToUs(sourceTime);
    src.request(us, rate);
    const exact = src.get(us);
    if (exact) return { frame: exact, approximate: false, pending: false };
    const near = src.nearest(us);
    if (near && Math.abs(near.timeUs - us) <= maxLagUs) return { frame: near, approximate: true, pending: false };
    return { frame: null, approximate: false, pending: true };
  }

  /** Exact frame (opens and decodes as needed). Null when the media can't be decoded. */
  async exact(clip: MediaClip, sourceTime: Flicks): Promise<DecodedFrame<VideoFrame> | null> {
    const e = this.entry(clip);
    const v = await e.opened;
    if (!v || this.entries.get(e.key) !== e) return null;
    e.lastUsed = performance.now();
    return v.source.seek(flicksToUs(sourceTime));
  }

  /** The exact frame for t if it is decoded already. */
  peekExact(clip: MediaClip, sourceTime: Flicks): DecodedFrame<VideoFrame> | null {
    const e = this.entries.get(this.keyOf(clip));
    return e?.video ? e.video.source.get(flicksToUs(sourceTime)) : null;
  }

  /** Synchronous read after exact() resolved. */
  peek(clip: MediaClip, sourceTime: Flicks): DecodedFrame<VideoFrame> | null {
    const e = this.entries.get(this.keyOf(clip));
    if (!e?.video) return null;
    const us = flicksToUs(sourceTime);
    return e.video.source.get(us) ?? e.video.source.nearest(us);
  }

  /** Start decoding a clip that is about to appear. */
  prime(clip: MediaClip, sourceTime: Flicks): void {
    const e = this.entry(clip);
    if (e.state === "ready" && e.video) e.video.source.request(flicksToUs(sourceTime), 0);
  }

  /** Close decoders that are idle and not in `keep`. */
  sweep(keep: ReadonlySet<string>, idleMs: number, now = performance.now()): void {
    for (const [k, e] of this.entries) {
      if (keep.has(k)) continue;
      if (now - e.lastUsed > idleMs) this.close(k, e);
    }
  }

  closeMedia(mediaId: Id): void {
    for (const [k, e] of this.entries) if (e.mediaId === mediaId) this.close(k, e);
    this.warnedDecode.delete(mediaId);
  }

  closeAll(): void {
    for (const [k, e] of this.entries) this.close(k, e);
  }

  decodeStats(): { decodeMsAvg: number; heldFrames: number; variants: Set<string> } {
    let sum = 0, n = 0, held = 0;
    const variants = new Set<string>();
    for (const e of this.entries.values()) {
      if (!e.video) continue;
      held += e.video.source.heldFrames;
      variants.add(e.video.variant);
      if (e.video.source.stats.decodedFrames > 0) { sum += e.video.source.stats.decodeMsAvg; n++; }
    }
    return { decodeMsAvg: n ? sum / n : 0, heldFrames: held, variants };
  }

  private enforceLimit(): void {
    if (this.entries.size <= this.maxOpen) return;
    const byAge = [...this.entries.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed);
    for (const [k, e] of byAge) {
      if (this.entries.size <= this.maxOpen) break;
      if (performance.now() - e.lastUsed < 250) continue; // in use right now
      this.close(k, e);
    }
  }

  private close(key: string, e: PoolEntry): void {
    this.entries.delete(key);
    e.video?.source.close();
    if (!e.video) void e.opened.then((v) => v?.source.close());
  }
}
