/**
 * Per-clip decode pipeline: a WebCodecs VideoDecoder fed from a demuxer cursor,
 * a bounded queue of decoded frames ahead of the playhead, and frame-accurate
 * seeking (restart from the previous keyframe, discard frames before the
 * target). The decoder and frame types are injectable so the scheduling logic
 * is unit-tested without WebCodecs.
 */
import { sampleAt, shouldContinue } from "../core/frame-index";
import type { SampleCursor, VideoDemuxer } from "./demux/types";

export interface FrameLike {
  readonly timestamp: number;
  readonly duration: number | null;
  close(): void;
}

export interface DecoderLike<C> {
  readonly decodeQueueSize: number;
  readonly state: "unconfigured" | "configured" | "closed";
  configure(config: VideoDecoderConfig): void;
  decode(chunk: C): void;
  flush(): Promise<void>;
  reset(): void;
  close(): void;
}

export interface DecoderHandlers<F> {
  output: (frame: F) => void;
  error: (e: Error) => void;
  dequeue: () => void;
}

export type DecoderFactory<C, F> = (h: DecoderHandlers<F>) => DecoderLike<C>;

export interface DecodedFrame<F> {
  frame: F;
  /** Media time (µs). */
  timeUs: number;
  durationUs: number;
}

export interface VideoSourceOptions {
  /** Decoded frames held at/after the playhead. Hardware decoders have small output pools. */
  maxQueue: number;
  /** Chunks in flight inside the decoder. */
  maxDecodeQueue: number;
  /** Without a sample table: how far past the decoded range continuing beats seeking. */
  continueWindowUs: number;
}

export const DEFAULT_SOURCE_OPTIONS: VideoSourceOptions = { maxQueue: 8, maxDecodeQueue: 6, continueWindowUs: 2_000_000 };

export interface SourceStats {
  decodedFrames: number;
  decodeMsAvg: number;
  restarts: number;
}

export class VideoSource<C, F extends FrameLike> {
  private frames: DecodedFrame<F>[] = [];
  private decoder: DecoderLike<C> | null = null;
  private cursor: SampleCursor<C> | null = null;
  private generation = 0;
  private targetUs = 0;
  private rate = 0;
  private pumping = false;
  /** A pump was requested while one was running (e.g. a seek during the end-of-stream flush). */
  private pumpAgain = false;
  private needKey = true;
  private ended = false;
  /** The decoder has emitted every frame after end of stream. */
  private drained = false;
  private closed = false;
  private discardBeforeUs = -Infinity;
  private lastFedUs = -Infinity;
  /** First decode index fed in this generation (indexed demuxers). */
  private genStart = -1;
  /** Time of the keyframe this generation started from (null until fed). */
  private genKeyUs: number | null = null;
  /** Latest frame time output in this generation. */
  private lastOutUs = -Infinity;
  private kickResolve: (() => void) | null = null;
  private waiters: { timeUs: number; resolve: (f: DecodedFrame<F> | null) => void }[] = [];
  private fedAt = new Map<number, number>();
  private decodeMsSum = 0;
  private decodeMsCount = 0;
  readonly stats: SourceStats = { decodedFrames: 0, decodeMsAvg: 0, restarts: 0 };
  /** Last decoder error (the source keeps working after a restart). */
  lastError: Error | null = null;
  onError: ((e: Error) => void) | null = null;
  /** Close the demuxer with the source (streaming demuxers are per source). */
  ownsDemuxer = false;

  constructor(
    readonly demuxer: VideoDemuxer<C>,
    private config: VideoDecoderConfig,
    private readonly makeDecoder: DecoderFactory<C, F>,
    private readonly opts: VideoSourceOptions = DEFAULT_SOURCE_OPTIONS,
    private readonly now: () => number = () => performance.now(),
  ) {}

  get frameDurationUs(): number { return this.demuxer.info.frameDurationUs; }
  get durationUs(): number { return this.demuxer.info.durationUs; }
  get heldFrames(): number { return this.frames.length; }

  /** Frame covering media time t (µs), or null if it isn't decoded yet. */
  get(timeUs: number): DecodedFrame<F> | null {
    const i = this.indexAtOrBefore(timeUs);
    if (i < 0) {
      // Before the first frame of the media: show the first frame.
      const first = this.frames[0];
      return first && timeUs < first.timeUs && first.timeUs <= this.frameDurationUs / 2 ? first : null;
    }
    const f = this.frames[i]!;
    const next = this.frames[i + 1];
    const end = next ? next.timeUs : f.timeUs + f.durationUs;
    if (timeUs < end) return f;
    // Past the last frame of the media: hold it (only once the decoder is drained).
    if (!next && this.drained && timeUs >= f.timeUs) return f;
    return null;
  }

  /** Nearest decoded frame at or before t (stale is fine), else the earliest held. */
  nearest(timeUs: number): DecodedFrame<F> | null {
    const i = this.indexAtOrBefore(timeUs);
    return i >= 0 ? this.frames[i]! : this.frames[0] ?? null;
  }

  /**
   * Tell the source where the playhead is going. Continues decoding forward
   * when that reaches t soonest, otherwise restarts from the keyframe before t.
   */
  request(timeUs: number, rate = 0): void {
    if (this.closed) return;
    const t = Math.max(0, Math.min(timeUs, Math.max(0, this.durationUs - 1)));
    this.targetUs = t;
    this.rate = rate;
    if (!this.decoder) this.createDecoder();
    const have = this.get(t);
    const first = this.frames[0];
    const backwards = first ? t < first.timeUs - 1 : false;
    let restart = false;
    if (!this.cursor) restart = true;
    else if (!have) {
      if (rate < 0) {
        // Reverse: wait while this generation's GOP decode can still produce t.
        const beforeGen = this.genKeyUs !== null && t < this.genKeyUs - 0.5;
        restart = beforeGen || this.lastOutUs > t + 0.5 || this.drained;
      } else if (backwards) restart = true;
      else if (this.demuxer.table && this.cursor.position >= 0) {
        const table = this.demuxer.table;
        const ticks = (t * table.timescale) / 1e6;
        const target = sampleAt(table, ticks);
        // Already fed this generation (B-frame reordering delays its output): wait for it.
        const pending = target >= this.genStart && target < this.cursor.position && t >= this.discardBeforeUs;
        restart = !pending && !shouldContinue(table, this.cursor.position, ticks, Math.ceil(this.opts.continueWindowUs / this.frameDurationUs));
      } else {
        // No sample table: continue while t is ahead of this generation's start and
        // within reach of what has been fed (the first feed may still be in flight).
        const horizon = Math.max(this.lastFedUs, this.frames[this.frames.length - 1]?.timeUs ?? -Infinity, this.discardBeforeUs);
        restart = this.drained || t < this.discardBeforeUs || t > horizon + this.opts.continueWindowUs;
      }
    }
    if (restart) this.restart(t);
    else if (rate < 0) this.evictAfter(t);
    else this.evictBefore(t);
    this.kick();
    void this.pump();
  }

  /** Exact frame for t; resolves when decoded (null if the media has no frame there). */
  seek(timeUs: number): Promise<DecodedFrame<F> | null> {
    this.request(timeUs, 0);
    const hit = this.get(this.targetUs);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve) => this.waiters.push({ timeUs: this.targetUs, resolve }));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.generation++;
    this.cursor?.cancel();
    this.cursor = null;
    if (this.ownsDemuxer) { try { this.demuxer.close(); } catch { /* already closed */ } }
    for (const f of this.frames) f.frame.close();
    this.frames = [];
    try { this.decoder?.close(); } catch { /* already closed */ }
    this.decoder = null;
    for (const w of this.waiters) w.resolve(null);
    this.waiters = [];
    this.kick();
  }

  /* ---------------------------------------------------------------- */

  private createDecoder(): void {
    const gen = () => this.generation;
    this.decoder = this.makeDecoder({
      output: (f) => this.onOutput(f, gen()),
      error: (e) => this.onDecoderError(e),
      dequeue: () => this.kick(),
    });
    this.decoder.configure(this.config);
  }

  private onDecoderError(e: Error): void {
    // Hardware decoders can claim support and then fail on the first frames (common with
    // Linux drivers). Fall back to software once, quietly, and remember it for this codec.
    if (this.config.hardwareAcceleration === "prefer-hardware" && !this.closed) {
      hardwareDecodeFailed(this.config.codec);
      this.config = { ...this.config, hardwareAcceleration: "prefer-software" };
      this.decoder = null;
      this.restart(this.targetUs);
      void this.pump();
      return;
    }
    this.lastError = e;
    this.onError?.(e);
    // WebCodecs closes the decoder on error; rebuild on the next request.
    this.decoder = null;
    this.cursor?.cancel();
    this.cursor = null;
    this.generation++;
    for (const w of this.waiters) w.resolve(this.nearest(w.timeUs));
    this.waiters = [];
  }

  private restart(t: number): void {
    this.stats.restarts++;
    this.generation++;
    this.cursor?.cancel();
    if (!this.decoder || this.decoder.state === "closed") this.createDecoder();
    else {
      try {
        this.decoder.reset();
        this.decoder.configure(this.config);
      } catch {
        this.createDecoder();
      }
    }
    const keep = this.get(t);
    for (const f of this.frames) if (f !== keep) f.frame.close();
    this.frames = keep ? [keep] : [];
    this.fedAt.clear();
    this.cursor = this.demuxer.openAt(t);
    this.genStart = this.cursor.position;
    this.discardBeforeUs = t;
    this.needKey = true;
    this.ended = false;
    this.drained = false;
    this.lastFedUs = -Infinity;
    this.genKeyUs = null;
    this.lastOutUs = -Infinity;
  }

  /** Close frames that ended before t (forward playback); keep the one covering t. */
  private evictBefore(t: number): void {
    if (this.rate < 0) return;
    let drop = 0;
    while (drop + 1 < this.frames.length && this.frames[drop + 1]!.timeUs <= t) drop++;
    for (let i = 0; i < drop; i++) this.frames[i]!.frame.close();
    if (drop) this.frames.splice(0, drop);
  }

  /** Reverse playback: frames after t have been shown already. */
  private evictAfter(t: number): void {
    while (this.frames.length > 1 && this.frames[this.frames.length - 1]!.timeUs > t + 0.5) this.frames.pop()!.frame.close();
  }

  /** Frames still useful in the playback direction. */
  private framesAhead(): number {
    let n = 0;
    if (this.rate < 0) {
      for (const f of this.frames) if (f.timeUs <= this.targetUs + 0.5) n++;
      return n;
    }
    for (const f of this.frames) if (f.timeUs + f.durationUs > this.targetUs) n++;
    return n;
  }

  /** Reverse playback decodes a GOP forward up to the target, then stops feeding. */
  private fedPastTarget(): boolean {
    return this.rate < 0 && this.lastFedUs > this.targetUs + 4 * this.frameDurationUs;
  }

  private kick(): void {
    const r = this.kickResolve;
    this.kickResolve = null;
    r?.();
  }

  private waitForKick(timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => { if (this.kickResolve === done) this.kickResolve = null; resolve(); }, timeoutMs);
      const done = () => { clearTimeout(timer); resolve(); };
      this.kickResolve = done;
    });
  }

  private async pump(): Promise<void> {
    if (this.pumping) { this.pumpAgain = true; return; }
    this.pumping = true;
    this.pumpAgain = false;
    try {
      while (!this.closed) {
        const gen = this.generation;
        const dec = this.decoder;
        const cur = this.cursor;
        if (!dec || !cur || this.ended) break;
        const full = this.rate < 0 ? this.fedPastTarget() : this.framesAhead() >= this.opts.maxQueue;
        if (full || dec.decodeQueueSize >= this.opts.maxDecodeQueue) {
          await this.waitForKick(50);
          continue;
        }
        let s;
        try {
          s = await cur.next();
        } catch (e) {
          if (gen === this.generation) this.onDecoderError(e instanceof Error ? e : new Error(String(e)));
          break;
        }
        if (gen !== this.generation || this.closed) continue;
        if (!s) {
          this.ended = true;
          try { await dec.flush(); } catch { /* reset during flush */ }
          if (gen === this.generation) {
            this.drained = true;
            this.resolveWaitersAtEnd();
            break;
          }
          // A seek restarted the decoder during the flush: keep pumping the new generation.
          continue;
        }
        if (this.needKey) {
          if (!s.key) continue;
          this.needKey = false;
          this.genKeyUs = s.timeUs;
        }
        this.fedAt.set(s.timeUs, this.now());
        try {
          dec.decode(s.chunk);
        } catch (e) {
          this.onDecoderError(e instanceof Error ? e : new Error(String(e)));
          break;
        }
        this.lastFedUs = Math.max(this.lastFedUs, s.timeUs);
      }
    } finally {
      this.pumping = false;
      // A restart can land while this loop is parked in flush()/cursor.next() for the
      // previous generation; that loop then exits, so start one for the new generation.
      if (this.pumpAgain && !this.closed) { this.pumpAgain = false; void this.pump(); }
    }
  }

  private onOutput(frame: F, gen: number): void {
    if (this.closed || gen !== this.generation) { frame.close(); return; }
    const timeUs = frame.timestamp - this.demuxer.info.timeOffsetUs;
    const durationUs = frame.duration && frame.duration > 0 ? frame.duration : this.frameDurationUs;
    const fed = this.fedAt.get(timeUs);
    if (fed !== undefined) {
      this.fedAt.delete(timeUs);
      this.decodeMsSum += this.now() - fed;
      this.decodeMsCount++;
      this.stats.decodeMsAvg = this.decodeMsSum / this.decodeMsCount;
      if (this.decodeMsCount > 240) { this.decodeMsSum = this.stats.decodeMsAvg * 120; this.decodeMsCount = 120; }
    }
    this.stats.decodedFrames++;
    if (timeUs > this.lastOutUs) this.lastOutUs = timeUs;
    // Insert sorted; replace duplicates. Frames before the target are dropped right
    // after (only the newest one at/before it can be on screen — VFR-safe).
    let i = this.frames.length;
    while (i > 0 && this.frames[i - 1]!.timeUs > timeUs) i--;
    const dup = this.frames[i - 1];
    if (dup && dup.timeUs === timeUs) { dup.frame.close(); this.frames[i - 1] = { frame, timeUs, durationUs }; }
    else this.frames.splice(i, 0, { frame, timeUs, durationUs });
    // Only the frame covering the target matters among those before it.
    this.dropStaleBeforeTarget();
    this.resolveWaiters();
    this.kick();
  }

  private dropStaleBeforeTarget(): void {
    if (this.rate < 0) {
      // Reverse: frames past the target are done; keep the newest maxQueue at/before it.
      const lim = this.targetUs + 0.5;
      while (this.frames.length > 1 && this.frames[this.frames.length - 1]!.timeUs > lim) this.frames.pop()!.frame.close();
      while (this.frames.length > this.opts.maxQueue) this.frames.shift()!.frame.close();
      return;
    }
    const t = this.targetUs;
    let keepFrom = 0;
    for (let k = 0; k < this.frames.length; k++) if (this.frames[k]!.timeUs <= t) keepFrom = k;
    for (let k = 0; k < keepFrom; k++) this.frames[k]!.frame.close();
    if (keepFrom) this.frames.splice(0, keepFrom);
    // Safety valve against runaway queues.
    while (this.frames.length > this.opts.maxQueue + 4) this.frames.pop()!.frame.close();
  }

  private resolveWaiters(): void {
    if (!this.waiters.length) return;
    const last = this.frames[this.frames.length - 1];
    this.waiters = this.waiters.filter((w) => {
      const f = this.get(w.timeUs);
      if (f) { w.resolve(f); return false; }
      // A later frame arrived but none covers w.timeUs exactly (VFR gap): show the previous one.
      if (last && last.timeUs > w.timeUs) { w.resolve(this.nearest(w.timeUs)); return false; }
      return true;
    });
  }

  private resolveWaitersAtEnd(): void {
    for (const w of this.waiters) w.resolve(this.get(w.timeUs) ?? this.nearest(w.timeUs));
    this.waiters = [];
  }

  private indexAtOrBefore(timeUs: number): number {
    const fr = this.frames;
    let lo = 0, hi = fr.length - 1, best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (fr[mid]!.timeUs <= timeUs + 0.5) { best = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return best;
  }
}

/** Real WebCodecs decoder factory. */
/** Codecs whose hardware decoder failed on this machine: decoded in software from then on. */
const hwFailed = new Set<string>();
export function hardwareDecodeFailed(codec: string): void { hwFailed.add(codec.split(".")[0]!); }
export function hardwareDecodeBroken(codec: string): boolean { return hwFailed.has(codec.split(".")[0]!); }

export const webCodecsDecoder: DecoderFactory<EncodedVideoChunk, VideoFrame> = (h) => {
  const d = new VideoDecoder({ output: h.output, error: (e) => h.error(e instanceof Error ? e : new Error(String(e))) });
  d.addEventListener("dequeue", () => h.dequeue());
  return d;
};
