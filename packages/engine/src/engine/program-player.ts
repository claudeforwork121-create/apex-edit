/**
 * Program monitor playback: transport + clock, per-frame plan building,
 * compositing and presentation, decode-ahead prefetch, buffering, auto preview
 * quality and stats.
 */
import {
  FLICKS_PER_SECOND, frameDuration, type EngineEvents, type Flicks, type Id, type MediaClip, type PlaybackState,
  type Sequence,
} from "@apex/contract";
import type { AudioDriver } from "../audio/driver";
import { PlaybackClock, resolvePlayhead } from "../core/clock";
import { AutoQuality, fixedScale, QUALITY_LEVELS, type QualityMode } from "../core/quality";
import { clipEnd, firstClipEndingAfter, sequenceDuration, sourceTimeAt } from "../core/timeline";
import type { MediaManager } from "../media/media-manager";
import type { Compositor } from "../render/compositor";
import type { LutStore } from "../render/lut-store";
import { TRANSFER_EXTENDED_SRGB, TRANSFER_SRGB, type OutputSpec } from "../render/plan";
import { buildPlan } from "../render/plan-builder";
import type { TextRasterizer } from "../render/text";
import { SourcePool } from "./source-pool";
import { StabilizeCache, TimelineResolver, type SceneProvider } from "./timeline-resolver";

type Emit = <K extends keyof EngineEvents>(event: K, ...args: Parameters<EngineEvents[K]>) => void;

export interface PlayerDeps {
  media: MediaManager;
  luts: LutStore;
  text: TextRasterizer;
  compositor: () => Compositor | null;
  scenes: () => SceneProvider | null;
  audio: () => AudioDriver | null;
  emit: Emit;
}

/**
 * Output encoding for the program monitor. HDR sequences are tone-mapped to SDR unless the monitor
 * is on an HDR canvas (`hdrCanvas`), where they show in extended range: 1.0 is SDR white (100 nits
 * in the engine's linear scale) and highlights go up to what the display can show.
 */
export function previewOutput(seq: Sequence, hdrCanvas = false): OutputSpec {
  const hdr = seq.settings.colorSpace === "rec2020-pq" || seq.settings.colorSpace === "rec2020-hlg";
  if (hdr && hdrCanvas) return { transfer: TRANSFER_EXTENDED_SRGB, gamut: "rec709", toneMap: false };
  return { transfer: TRANSFER_SRGB, gamut: "rec709", toneMap: hdr };
}

/** Floor to the frame grid, tolerating times a hair before a boundary. */
export function snapDown(t: Flicks, fd: Flicks): Flicks {
  return Math.floor((t + fd * 1e-3) / fd) * fd;
}

const PLAY_PREFETCH_SEC = 1.5;
const STALL_BUFFER_MS = 150;
const SCRUB_GIVE_UP_MS = 3000;

export class ProgramPlayer {
  private seq: Sequence | null = null;
  private stateV: PlaybackState = "stopped";
  private readonly clock = new PlaybackClock();
  private playRate = 1;
  private loop: { start: Flicks; end: Flicks } | null = null;
  private t: Flicks = 0;
  private presentedT: Flicks = -1;
  private dirty = true;
  private exactShown = false;
  private raf = 0;
  private disposed = false;
  private canvasW = 1;
  private canvasH = 1;
  private quality: QualityMode = "auto";
  private readonly autoQ = new AutoQuality(1000 / 60);
  private seekGen = 0;
  private waiters: { gen: number; resolve: () => void; at: number }[] = [];
  private stallSince = 0;
  /** When the current paused frame first had to wait for a source (0 = not waiting). */
  private scrubPendingAt = 0;
  private slowPoll: ReturnType<typeof setTimeout> | null = null;
  private readonly pool: SourcePool;
  private readonly stab: StabilizeCache;
  private readonly resolver: TimelineResolver;
  private warnedEffects = new Set<string>();
  private renderError = false;
  // Stats
  private framesPresented = 0;
  private dropped = 0;
  private renderMsSum = 0;
  private renderMsN = 0;
  private statsAt = 0;
  private sweepAt = 0;
  private trimAt = 0;
  private lastTickAt = 0;
  private displayMs = 1000 / 60;
  private lastScale = 1;
  private lastTimeEmitted: Flicks = -1;

  constructor(private readonly deps: PlayerDeps, private readonly canvas: HTMLCanvasElement) {
    this.pool = new SourcePool(deps.media, "program", 16, () => this.invalidate(false), (mediaId, e) => {
      const a = deps.media.asset(mediaId);
      deps.emit("warning", { code: "decode-error", message: `Decoding ${a?.name ?? "a clip"} failed (${e.message}); retrying. A proxy may help.`, mediaId });
    });
    this.stab = new StabilizeCache(deps.media, () => this.invalidate(true));
    this.resolver = new TimelineResolver(this.pool, deps.media, deps.text, this.stab, deps.scenes);
  }

  /* ------------------------------ inputs ------------------------------ */

  setSequence(seq: Sequence | null): void {
    if (seq === this.seq) return;
    const switched = !seq || !this.seq || seq.id !== this.seq.id;
    this.seq = seq;
    this.deps.audio()?.setSequence(seq);
    if (switched) {
      this.pool.closeAll();
      if (seq) this.t = Math.min(this.t, Math.max(0, sequenceDuration(seq)));
    }
    this.invalidate(true);
  }

  get sequence(): Sequence | null { return this.seq; }

  /** Media variants changed (proxy made, relinked): reopen its decoders. */
  mediaChanged(mediaId: Id): void {
    this.pool.closeMedia(mediaId);
    this.stab.clearMedia(mediaId);
    this.invalidate(true);
  }

  /** HDR preview: wanted by the user, and whether the current compositor gave us an HDR canvas. */
  private hdrWanted = false;
  private hdrComp: Compositor | null = null;
  private hdrActive = false;

  /** Ask for an HDR program monitor. Returns whether it's active (WebGPU with an HDR canvas). */
  setHdrPreview(on: boolean): boolean {
    this.hdrWanted = on;
    this.hdrComp = null;
    const active = this.syncHdr();
    const comp = this.deps.compositor();
    if (comp?.hasProgramFrame() && this.seq) comp.present(this.canvasW, this.canvasH, this.output(this.seq));
    this.invalidate(true);
    return active;
  }

  /** Re-applies the HDR surface after the compositor was recreated (device lost, backend switch). */
  private syncHdr(): boolean {
    const comp = this.deps.compositor();
    if (comp !== this.hdrComp) {
      this.hdrComp = comp;
      this.hdrActive = !!comp?.setHdrOutput?.(this.hdrWanted) && this.hdrWanted;
    }
    return this.hdrActive;
  }

  private output(seq: Sequence): OutputSpec { return previewOutput(seq, this.syncHdr()); }

  resize(cssW: number, cssH: number, dpr: number): void {
    const w = Math.max(1, Math.round(cssW * dpr)), h = Math.max(1, Math.round(cssH * dpr));
    if (w === this.canvasW && h === this.canvasH && this.canvas.width === w && this.canvas.height === h) return;
    this.canvasW = w; this.canvasH = h;
    this.canvas.width = w; this.canvas.height = h;
    // Re-present the last frame immediately at the new size, then re-render (scale may change).
    const comp = this.deps.compositor();
    if (comp?.hasProgramFrame() && this.seq) comp.present(w, h, this.output(this.seq));
    this.invalidate(true);
  }

  setQuality(q: QualityMode): void {
    if (q === this.quality) return;
    this.quality = q;
    this.autoQ.reset();
    this.invalidate(true);
  }

  /** Something visible changed: re-render the current frame. */
  invalidate(force: boolean): void {
    if (force) { this.dirty = true; this.scrubPendingAt = 0; }
    else if (!this.exactShown) this.dirty = true;
    this.schedule();
  }

  /* ----------------------------- transport ----------------------------- */

  get state(): PlaybackState { return this.stateV; }
  get time(): Flicks { return this.stateV === "playing" ? this.currentPlayingTime() : this.t; }

  play(): void { this.startPlaying(this.playRate > 0 ? this.playRate : 1); }

  pause(): void {
    if (this.stateV !== "playing" && this.stateV !== "buffering") return;
    const fd = this.seq ? frameDuration(this.seq.settings.fps) : 1;
    this.t = this.seq ? snapDown(this.time, fd) : this.time;
    this.clock.set(this.t, 0);
    this.deps.audio()?.stop();
    this.setState("paused");
    this.dirty = true;
    this.emitStats(performance.now(), true);
    this.schedule();
  }

  setRate(rate: number): void {
    if (!Number.isFinite(rate) || rate === 0) { this.pause(); return; }
    this.playRate = rate;
    this.startPlaying(rate);
  }

  setLoop(range: { start: Flicks; end: Flicks } | null): void {
    this.loop = range && range.end > range.start ? { start: range.start, end: range.end } : null;
  }

  seek(t: Flicks): Promise<void> {
    const seq = this.seq;
    const dur = seq ? sequenceDuration(seq) : 0;
    const target = Math.max(0, Math.min(Math.round(t), Math.max(0, dur)));
    const playing = this.stateV === "playing" || this.stateV === "buffering";
    this.t = target;
    this.clock.set(target, playing ? this.clock.rate || this.playRate : 0);
    if (playing) this.deps.audio()?.start(target, this.clock.rate || this.playRate);
    this.seekGen++;
    this.scrubPendingAt = 0;
    this.exactShown = false;
    this.dirty = true;
    const gen = this.seekGen;
    const p = new Promise<void>((resolve) => this.waiters.push({ gen, resolve, at: performance.now() }));
    this.schedule();
    return p;
  }

  async stepFrames(n: number): Promise<void> {
    if (this.stateV === "playing" || this.stateV === "buffering") this.pause();
    const fd = this.seq ? frameDuration(this.seq.settings.fps) : Math.round(FLICKS_PER_SECOND / 30);
    await this.seek(snapDown(this.t, fd) + Math.round(n) * fd);
  }

  dispose(): void {
    this.disposed = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (this.slowPoll) clearTimeout(this.slowPoll);
    this.pool.closeAll();
    for (const w of this.waiters) w.resolve();
    this.waiters = [];
  }

  /* ------------------------------ internals ------------------------------ */

  private startPlaying(rate: number): void {
    const seq = this.seq;
    if (!seq || this.disposed) return;
    const range = this.playRange(seq);
    const fd = frameDuration(seq.settings.fps);
    let t = this.stateV === "playing" ? this.currentPlayingTime() : this.t;
    if (this.loop) {
      if (t < this.loop.start || t >= this.loop.end) t = rate > 0 ? this.loop.start : this.loop.end - fd;
    } else if (rate > 0 && t >= range.end - fd / 2) t = range.start;
    else if (rate < 0 && t <= range.start) t = Math.max(range.start, range.end - fd);
    this.t = t;
    this.clock.set(t, rate);
    this.deps.audio()?.start(t, rate);
    this.stallSince = 0;
    this.dropped = 0;
    this.framesPresented = 0;
    this.statsAt = performance.now();
    this.setState("playing");
    this.schedule();
  }

  private currentPlayingTime(): Flicks {
    const heard = this.deps.audio()?.heardTime();
    if (heard !== null && heard !== undefined && this.clock.rate !== 0) {
      this.clock.set(heard, this.clock.rate);
      return heard;
    }
    return this.clock.time();
  }

  private playRange(seq: Sequence): { start: Flicks; end: Flicks } {
    return this.loop ?? { start: 0, end: Math.max(0, sequenceDuration(seq)) };
  }

  private setState(s: PlaybackState): void {
    if (s === this.stateV) return;
    this.stateV = s;
    this.deps.emit("state", s);
  }

  private schedule(): void {
    if (this.raf || this.disposed) return;
    if (this.slowPoll) { clearTimeout(this.slowPoll); this.slowPoll = null; }
    this.raf = requestAnimationFrame(this.tick);
  }

  /** Paused and still waiting on a source after giving up: poll gently. */
  private scheduleSlow(): void {
    if (this.raf || this.slowPoll || this.disposed) return;
    this.slowPoll = setTimeout(() => { this.slowPoll = null; this.schedule(); }, 250);
  }

  private previewScale(seq: Sequence, comp: Compositor): number {
    const fixed = fixedScale(this.quality);
    let s: number;
    if (fixed !== null) s = fixed;
    else {
      // Never composite above what the monitor can show; then drop further when slow.
      const fit = Math.min(1, Math.max(this.canvasW / seq.settings.width, this.canvasH / seq.settings.height));
      const ceiling = [...QUALITY_LEVELS].reverse().find((l) => l >= fit - 1e-6) ?? 1;
      s = Math.min(ceiling, this.autoQ.scale);
    }
    const maxDim = Math.max(256, comp.maxTextureSize);
    return Math.min(s, maxDim / seq.settings.width, maxDim / seq.settings.height);
  }

  private readonly tick = (now: number): void => {
    this.raf = 0;
    if (this.disposed) return;
    if (this.lastTickAt) {
      const dt = now - this.lastTickAt;
      if (dt > 2 && dt < 100) this.displayMs = this.displayMs * 0.95 + dt * 0.05;
    }
    this.lastTickAt = now;
    const seq = this.seq;
    const comp = this.deps.compositor();
    if (!seq || !comp) {
      this.resolveWaiters(Infinity);
      return;
    }
    const fd = frameDuration(seq.settings.fps);
    let again = false;

    if (this.stateV === "playing") {
      const range = this.playRange(seq);
      const raw = this.currentPlayingTime();
      const r = resolvePlayhead(raw, this.clock.rate, range.start, range.end, this.loop !== null);
      if (r.wrapped) {
        this.clock.set(r.t, this.clock.rate);
        this.deps.audio()?.start(r.t, this.clock.rate);
      }
      if (r.ended) {
        this.t = this.clock.rate >= 0 ? Math.max(range.start, Math.ceil(range.end / fd) * fd - fd) : range.start;
        this.clock.set(this.t, 0);
        this.deps.audio()?.stop();
        this.setState("paused");
        this.dirty = true;
        this.emitStats(now, true);
      } else {
        this.t = r.t;
        again = true;
      }
    }

    const playing = this.stateV === "playing" || this.stateV === "buffering";
    const frameT = snapDown(this.t, fd);
    const need = this.dirty || frameT !== this.presentedT || (!playing && !this.exactShown);
    if (need) {
      const mode = playing ? "play" : "scrub";
      const res = this.renderAt(seq, comp, frameT, mode, now);
      if (res.presented) {
        this.presentedT = frameT;
        this.dirty = false;
        this.exactShown = res.exact;
        this.stallSince = 0;
        if (frameT !== this.lastTimeEmitted) {
          this.lastTimeEmitted = frameT;
          this.deps.emit("time", frameT);
        }
        if (playing || res.exact) this.resolveWaiters(this.seekGen);
        if (this.stateV === "buffering") {
          this.clock.set(this.t, this.playRate);
          this.deps.audio()?.start(this.t, this.playRate);
          this.setState("playing");
        }
      }
      if (playing && (!res.presented || !res.exact)) this.dropped++;
      if (this.stateV === "playing" && !res.presented) {
        if (!this.stallSince) this.stallSince = now;
        else if (now - this.stallSince > STALL_BUFFER_MS) {
          this.t = frameT;
          this.clock.set(frameT, 0);
          this.deps.audio()?.stop();
          this.setState("buffering");
        }
      }
      if (!res.presented || !res.exact) again = true;
    }
    if (this.stateV === "buffering") again = true;

    if (playing) this.prefetch(seq, frameT, this.clock.rate || this.playRate);
    if (now - this.sweepAt > 500) {
      this.sweepAt = now;
      const keep = new Set(this.resolver.used);
      for (const k of this.prefetchKeys) keep.add(k);
      this.pool.sweep(keep, playing ? 1500 : 4000, now);
    }
    if (now - this.trimAt > 5000) { this.trimAt = now; comp.trim(); }
    if (playing) this.emitStats(now, false);
    // Seeks that can never complete exactly (missing media) resolve after a while.
    if (this.waiters.length && now - this.waiters[0]!.at > SCRUB_GIVE_UP_MS + 1000) this.resolveWaiters(Infinity);
    const gaveUp = !playing && this.scrubPendingAt > 0 && now - this.scrubPendingAt > SCRUB_GIVE_UP_MS;
    if (playing || this.waiters.length) this.schedule();
    else if (again) { if (gaveUp) this.scheduleSlow(); else this.schedule(); }
  };

  private renderAt(seq: Sequence, comp: Compositor, t: Flicks, mode: "play" | "scrub", now: number): { presented: boolean; exact: boolean } {
    const scale = this.previewScale(seq, comp);
    const r = this.resolver;
    r.begin(mode, mode === "play" ? this.clock.rate || this.playRate : 0);
    r.playLagUs = Math.max(250_000, 4 * (frameDuration(seq.settings.fps) * 1e6) / FLICKS_PER_SECOND);
    const t0 = performance.now();
    let built;
    try {
      built = buildPlan({
        seq, t, scale, resolve: r, luts: this.deps.luts,
        onUnknownEffect: (type) => {
          if (this.warnedEffects.has(type)) return;
          this.warnedEffects.add(type);
          this.deps.emit("warning", { code: "unknown-effect", message: `Effect "${type}" isn't available in this engine version; it is skipped.` });
        },
      });
    } catch (e) {
      this.reportRenderError(e);
      return { presented: false, exact: false };
    }
    let giveUp = false;
    if (mode === "scrub" && (built.pending > 0 || r.approx > 0)) {
      if (!this.scrubPendingAt) this.scrubPendingAt = now;
      giveUp = now - this.scrubPendingAt > SCRUB_GIVE_UP_MS;
    } else if (mode === "scrub") this.scrubPendingAt = 0;
    if (built.pending > 0 && !giveUp) return { presented: false, exact: false };
    try {
      comp.render(built.plan, "program");
      comp.present(this.canvasW, this.canvasH, this.output(seq));
    } catch (e) {
      this.reportRenderError(e);
      return { presented: false, exact: false };
    }
    const cpuMs = performance.now() - t0;
    this.renderError = false;
    this.lastScale = scale;
    this.framesPresented++;
    this.renderMsSum += Math.max(cpuMs, comp.lastGpuMs);
    this.renderMsN++;
    if (mode === "play" && this.quality === "auto") {
      const budget = Math.max(this.displayMs, (frameDuration(seq.settings.fps) * 1000) / FLICKS_PER_SECOND);
      this.autoQ.setFrameBudget(budget);
      const frameMs = Math.max(cpuMs, comp.lastGpuMs);
      if (this.autoQ.record({ frameMs, late: frameMs > budget * 1.1 }, now)) this.emitStats(now, true);
    }
    return { presented: true, exact: built.pending === 0 && r.approx === 0 };
  }

  private reportRenderError(e: unknown): void {
    if (this.renderError) return;
    this.renderError = true;
    this.deps.emit("error", { code: "render-failed", message: `Rendering failed: ${e instanceof Error ? e.message : String(e)}`, fatal: false });
  }

  private prefetchKeys = new Set<string>();

  /** Prime decoders for clips that start within the lookahead window. */
  private prefetch(seq: Sequence, t: Flicks, rate: number): void {
    const keys = this.prefetchKeys;
    keys.clear();
    const horizon = Math.round(FLICKS_PER_SECOND * PLAY_PREFETCH_SEC * Math.max(1, Math.abs(rate)));
    const fwd = rate >= 0;
    const visit = (from: Flicks, to: Flicks) => {
      for (const track of seq.videoTracks) {
        if (track.muted) continue;
        const clips = track.clips;
        let lead = 0;
        for (const c of clips) if (c.transitionIn) lead = Math.max(lead, c.transitionIn.duration);
        for (let i = firstClipEndingAfter(clips, from - lead); i < clips.length; i++) {
          const c = clips[i]!;
          const visStart = c.start - (c.transitionIn ? c.transitionIn.duration : 0);
          if (visStart > to) break;
          if (c.type !== "media" || c.stream !== "video" || !c.enabled) continue;
          const end = clipEnd(c);
          if (visStart <= t && t < end) continue; // on screen: the renderer drives it
          if (fwd ? visStart <= t : end > t) continue; // already passed
          const at = fwd ? Math.max(visStart, from) : Math.min(end - 1, to);
          this.primeClip(c, at);
          keys.add(this.pool.keyOf(c));
        }
      }
    };
    if (fwd) visit(t, t + horizon); else visit(t - horizon, t);
    // About to wrap a loop: warm up the loop start too.
    if (this.loop && fwd && this.loop.end - t < horizon) visit(this.loop.start, this.loop.start + Math.round(FLICKS_PER_SECOND * 0.5));
  }

  private primeClip(c: MediaClip, timelineT: Flicks): void {
    const asset = this.deps.media.asset(c.mediaId);
    if (!asset || asset.kind !== "video" || asset.offline) return;
    const fd = asset.video ? frameDuration(asset.video.fps) : 0;
    const st = Math.max(0, Math.min(sourceTimeAt(c, timelineT), Math.max(0, asset.duration - fd)));
    this.pool.prime(c, st);
  }

  private resolveWaiters(gen: number): void {
    if (!this.waiters.length) return;
    this.waiters = this.waiters.filter((w) => {
      if (w.gen <= gen) { w.resolve(); return false; }
      return true;
    });
  }

  private emitStats(now: number, force: boolean): void {
    const elapsed = now - this.statsAt;
    if (!force && elapsed < 1000) return;
    const comp = this.deps.compositor();
    const d = this.pool.decodeStats();
    const seq = this.seq;
    const frameMB = seq ? (seq.settings.width * seq.settings.height * 1.5) / (1024 * 1024) : 0;
    this.deps.emit("stats", {
      fps: elapsed > 0 ? (this.framesPresented * 1000) / elapsed : 0,
      droppedFrames: this.dropped,
      decodeMsAvg: d.decodeMsAvg,
      renderMsAvg: this.renderMsN ? this.renderMsSum / this.renderMsN : 0,
      previewScale: this.lastScale,
      gpuMemoryMB: (comp?.memoryMB() ?? 0) + d.heldFrames * frameMB,
    });
    this.statsAt = now;
    this.framesPresented = 0;
    this.renderMsSum = 0;
    this.renderMsN = 0;
  }
}
