/**
 * Audio output: a main-thread mixer feeding an AudioWorklet through a short
 * queue (~150 ms lead). The worklet reports which timeline sample it is playing
 * at which context frame; combined with getOutputTimestamp() that gives the
 * exact time the listener hears, which the video clock follows (A/V sync).
 */
import { FLICKS_PER_SECOND, type EngineEvents, type Flicks, type MediaAsset, type Sequence, type Track } from "@apex/contract";
import type { MediaManager } from "../media/media-manager";
import type { SourceAudio } from "../engine/source-monitor";
import type { AudioDriver } from "./driver";
import { gainToDb } from "./dsp";
import { activeRange, Mixer } from "./mixer";
import { PcmCache } from "./pcm-cache";

type Emit = <K extends keyof EngineEvents>(event: K, ...args: Parameters<EngineEvents[K]>) => void;

const WORKLET = `
class ApexOut extends AudioWorkletProcessor {
  constructor() {
    super();
    this.q = []; this.cur = null; this.off = 0; this.gen = 0; this.playing = false;
    this.pkL = 0; this.pkR = 0; this.sqL = 0; this.sqR = 0; this.cnt = 0; this.under = false; this.firstPos = null; this.firstFrame = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.t === "buf") { if (m.gen === this.gen) this.q.push(m); }
      else if (m.t === "gen") { this.gen = m.gen; this.q = []; this.cur = null; this.off = 0; this.playing = m.playing; this.firstPos = null; }
    };
  }
  process(inputs, outputs) {
    const out = outputs[0];
    const L = out[0], R = out[1] || out[0];
    const N = L.length;
    let i = 0, pos = null;
    while (i < N) {
      if (!this.cur) { this.cur = this.q.shift() || null; this.off = 0; if (!this.cur) break; }
      const c = this.cur;
      if (pos === null) pos = c.pos + this.off * c.rate;
      const take = Math.min(N - i, c.n - this.off);
      L.set(c.l.subarray(this.off, this.off + take), i);
      R.set(c.r.subarray(this.off, this.off + take), i);
      i += take; this.off += take;
      if (this.off >= c.n) this.cur = null;
    }
    if (i < N) { L.fill(0, i); R.fill(0, i); if (this.playing && i === 0) this.under = true; }
    for (let k = 0; k < N; k++) {
      const a = L[k], b = R[k];
      const aa = a < 0 ? -a : a, bb = b < 0 ? -b : b;
      if (aa > this.pkL) this.pkL = aa; if (bb > this.pkR) this.pkR = bb;
      this.sqL += a * a; this.sqR += b * b;
    }
    if (pos !== null && this.firstPos === null) { this.firstPos = pos; this.firstFrame = currentFrame; }
    this.cnt += N;
    if (this.cnt >= 1536) {
      let queued = this.cur ? this.cur.n - this.off : 0;
      for (const b of this.q) queued += b.n;
      this.port.postMessage({ t: "pos", gen: this.gen, pos: this.firstPos, frame: this.firstFrame, queued, at: currentFrame + N,
        pkL: this.pkL, pkR: this.pkR, rmsL: Math.sqrt(this.sqL / this.cnt), rmsR: Math.sqrt(this.sqR / this.cnt), under: this.under });
      this.pkL = this.pkR = this.sqL = this.sqR = 0; this.cnt = 0; this.under = false; this.firstPos = null;
    }
    return true;
  }
}
registerProcessor("apex-out", ApexOut);
`;

const BLOCK = 1024;
const LEAD_SEC = 0.15;
const PREFETCH_SEC = 3;

interface PosReport { gen: number; pos: number | null; frame: number; queued: number; at: number; pkL: number; pkR: number; rmsL: number; rmsR: number; under: boolean }

export class AudioEngine implements AudioDriver, SourceAudio {
  private seq: Sequence | null = null;
  private sourceSeq: Sequence | null = null;
  private mode: "program" | "source" = "program";
  private readonly mixer: Mixer;
  private readonly pcm: PcmCache;
  private gen = 0;
  private playing = false;
  private priming = false;
  private primeUntil = 0;
  private pos = 0; // next timeline sample to mix
  private rate = 1;
  private startT: Flicks = 0;
  private anchor: { pos: number; frame: number } | null = null;
  private queued = 0;
  private queuedAt = 0;
  private sentSince = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private hold: [number, number] = [-90, -90];
  private holdAt: [number, number] = [0, 0];
  private lastUnderWarn = 0;
  private readonly fps: number;
  private disposed = false;

  private constructor(
    private readonly ctx: AudioContext,
    private readonly node: AudioWorkletNode,
    private readonly gain: GainNode,
    private readonly media: MediaManager,
    private readonly emit: Emit,
  ) {
    this.pcm = new PcmCache(media, ctx.sampleRate);
    this.mixer = new Mixer(ctx.sampleRate, this.pcm, BLOCK);
    this.mixer.hasAudio = (id) => { const a = media.asset(id); return !!a && !!a.audio && !a.offline; };
    this.fps = FLICKS_PER_SECOND / ctx.sampleRate;
    node.port.onmessage = (e: MessageEvent<PosReport & { t: string }>) => this.onReport(e.data);
  }

  static async create(opts: { audioContext?: AudioContext; media: MediaManager; emit: Emit }): Promise<AudioEngine> {
    const ctx = opts.audioContext ?? new AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
    const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
    try {
      await ctx.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    const node = new AudioWorkletNode(ctx, "apex-out", { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
    const gain = ctx.createGain();
    node.connect(gain).connect(ctx.destination);
    return new AudioEngine(ctx, node, gain, opts.media, opts.emit);
  }

  /* ------------------------------ AudioDriver ------------------------------ */

  setSequence(seq: Sequence | null): void { this.seq = seq; }

  setMasterVolume(g: number): void {
    this.gain.gain.setTargetAtTime(Math.max(0, g), this.ctx.currentTime, 0.01);
  }

  start(t: Flicks, rate: number): void {
    this.mode = "program";
    this.begin(t, rate);
  }

  stop(): void {
    if (this.mode === "program") this.halt();
  }

  private halt(): void {
    if (!this.playing) return;
    this.playing = false;
    this.priming = false;
    this.anchor = null;
    this.gen++;
    this.node.port.postMessage({ t: "gen", gen: this.gen, playing: false });
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    this.emit("meters", [-90, -90], [-90, -90]);
    this.hold = [-90, -90];
  }

  heardTime(): Flicks | null {
    if (!this.playing || this.mode !== "program") return null;
    return this.heard();
  }

  /* ------------------------------ SourceAudio ------------------------------ */

  startSource(asset: MediaAsset, t: Flicks, rate: number): void {
    this.sourceSeq = sourceSequence(asset, this.ctx.sampleRate);
    this.mode = "source";
    this.begin(t, rate);
  }

  stopSource(): void { if (this.mode === "source") this.halt(); }

  sourceHeardTime(): Flicks | null {
    if (!this.playing || this.mode !== "source") return null;
    return this.heard();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.halt();
    this.node.disconnect();
    this.gain.disconnect();
    void this.ctx.close().catch(() => undefined);
  }

  /** Mix a timeline range offline (export): waits for PCM so nothing is dropped. */
  async mixRange(seq: Sequence, start: Flicks, end: Flicks, onBlock: (l: Float32Array, r: Float32Array, n: number) => Promise<void> | void, isCancelled: () => boolean): Promise<void> {
    const mixer = new Mixer(this.ctx.sampleRate, this.pcm, 8192);
    mixer.hasAudio = this.mixer.hasAudio;
    const fps = this.fps;
    let pos = Math.round(start / fps);
    const endPos = Math.round(end / fps);
    const l = new Float32Array(8192), r = new Float32Array(8192);
    while (pos < endPos) {
      if (isCancelled()) throw new Error("Export cancelled");
      const n = Math.min(8192, endPos - pos);
      await this.waitForPcm(seq, pos * fps, (pos + n) * fps, 1, 20_000);
      mixer.render(seq, pos, 1, l, r, n);
      await onBlock(l, r, n);
      pos += n;
    }
  }

  get sampleRate(): number { return this.ctx.sampleRate; }

  /* ------------------------------ internals ------------------------------ */

  private current(): Sequence | null { return this.mode === "source" ? this.sourceSeq : this.seq; }

  private begin(t: Flicks, rate: number): void {
    if (this.disposed) return;
    if (this.ctx.state === "suspended") void this.ctx.resume().catch(() => undefined);
    this.gen++;
    this.playing = true;
    this.priming = true;
    this.primeUntil = performance.now() + 250;
    this.rate = rate;
    this.startT = t;
    this.pos = t / this.fps;
    this.anchor = null;
    this.queued = 0;
    this.sentSince = 0;
    this.queuedAt = this.ctx.currentTime * this.ctx.sampleRate;
    this.mixer.reset();
    this.node.port.postMessage({ t: "gen", gen: this.gen, playing: true });
    this.prefetch();
    if (!this.timer) this.timer = setInterval(() => this.pump(), 20);
    this.pump();
  }

  private heard(): Flicks | null {
    if (this.ctx.state !== "running") {
      // Suspended output can't drive the clock; let the video clock run on its own.
      return performance.now() > this.primeUntil + 300 ? null : this.startT;
    }
    const a = this.anchor;
    if (!a) return performance.now() > this.primeUntil + 500 ? null : this.startT;
    const ts = this.ctx.getOutputTimestamp();
    const ctxTime = (ts.contextTime ?? this.ctx.currentTime) + (ts.performanceTime ? (performance.now() - ts.performanceTime) / 1000 : 0);
    const heardFrame = ctxTime * this.ctx.sampleRate;
    const pos = a.pos + Math.max(0, heardFrame - a.frame) * this.rate;
    return Math.round(pos * this.fps);
  }

  private onReport(m: PosReport & { t: string }): void {
    if (m.t !== "pos" || m.gen !== this.gen) return;
    this.queued = m.queued;
    this.queuedAt = m.at;
    this.sentSince = 0;
    if (m.pos !== null && this.playing) {
      // Re-anchor on every report (absorbs under-runs).
      this.anchor = { pos: m.pos, frame: m.frame };
    }
    if (m.under && this.playing && !this.priming) {
      const now = performance.now();
      if (now - this.lastUnderWarn > 10_000) {
        this.lastUnderWarn = now;
        console.warn("[engine] audio under-run (mixer fell behind)");
      }
    }
    if (this.playing) this.meters(m);
  }

  private meters(m: PosReport): void {
    const now = performance.now();
    const lv: [number, number] = [Math.max(-90, gainToDb(m.pkL)), Math.max(-90, gainToDb(m.pkR))];
    for (let c = 0; c < 2; c++) {
      if (lv[c]! >= this.hold[c]!) { this.hold[c] = lv[c]!; this.holdAt[c] = now; }
      else if (now - this.holdAt[c]! > 1000) this.hold[c] = Math.max(lv[c]!, this.hold[c]! - 20 * 0.032);
    }
    this.emit("meters", lv, [this.hold[0], this.hold[1]]);
  }

  private prefetch(): void {
    const seq = this.current();
    if (!seq) return;
    const fps = this.fps;
    const t0 = this.pos * fps;
    const span = PREFETCH_SEC * FLICKS_PER_SECOND * Math.max(1, Math.abs(this.rate));
    const lo = this.rate >= 0 ? t0 : t0 - span, hi = this.rate >= 0 ? t0 + span : t0;
    forClipsIn(seq, lo, hi, (c) => {
      const s0 = c.sourceIn / fps + (Math.max(lo, c.start) - c.start) / fps * c.speed;
      const s1 = c.sourceIn / fps + (Math.min(hi, c.start + c.duration) - c.start) / fps * c.speed;
      this.pcm.prefetch(c.mediaId, Math.min(s0, s1) - this.ctx.sampleRate * 0.1, Math.max(s0, s1) + this.ctx.sampleRate * 0.1);
    });
  }

  private async waitForPcm(seq: Sequence, lo: Flicks, hi: Flicks, rate: number, timeoutMs: number): Promise<void> {
    const until = performance.now() + timeoutMs;
    for (;;) {
      if (this.pcmReady(seq, lo, hi, rate)) return;
      if (performance.now() > until) return;
      await new Promise((r) => setTimeout(r, 15));
    }
  }

  private pcmReady(seq: Sequence, lo: Flicks, hi: Flicks, rate: number): boolean {
    const fps = this.fps;
    let ok = true;
    forClipsIn(seq, lo, hi, (c) => {
      if (!this.mixer.hasAudio(c.mediaId)) return;
      const s0 = c.sourceIn / fps + (Math.max(lo, c.start) - c.start) / fps * c.speed;
      const s1 = c.sourceIn / fps + (Math.min(hi, c.start + c.duration) - c.start) / fps * c.speed;
      const a = Math.min(s0, s1), b = Math.max(s0, s1) + 2;
      this.pcm.prefetch(c.mediaId, a, b);
      if (!this.pcm.ready(c.mediaId, a, b)) ok = false;
    });
    void rate;
    return ok;
  }

  private pump(): void {
    if (!this.playing || this.disposed) return;
    const seq = this.current();
    const sr = this.ctx.sampleRate;
    if (this.priming) {
      const lo = this.pos * this.fps;
      const hi = lo + 0.5 * FLICKS_PER_SECOND * this.rate;
      if (seq && !this.pcmReady(seq, Math.min(lo, hi), Math.max(lo, hi), this.rate) && performance.now() < this.primeUntil) return;
      this.priming = false;
    }
    // Frames still queued in the worklet (estimated between its ~32 ms reports).
    const playedSince = Math.max(0, this.ctx.currentTime * sr - this.queuedAt);
    let ahead = Math.max(0, this.queued - playedSince) + this.sentSince;
    const lead = LEAD_SEC * sr;
    let blocks = 0;
    while (ahead < lead && blocks < 32) {
      const l = new Float32Array(BLOCK), r = new Float32Array(BLOCK);
      this.mixer.render(seq, this.pos, this.rate, l, r, BLOCK);
      this.node.port.postMessage({ t: "buf", gen: this.gen, pos: this.pos, rate: this.rate, n: BLOCK, l, r }, [l.buffer, r.buffer]);
      this.pos += this.rate * BLOCK;
      this.sentSince += BLOCK;
      ahead += BLOCK;
      blocks++;
    }
    if (blocks) this.prefetch();
  }
}

/** Calls fn for every audible audio media clip overlapping [lo, hi) (flicks). */
function forClipsIn(seq: Sequence, lo: number, hi: number, fn: (c: Extract<Track["clips"][number], { type: "media" }>) => void): void {
  const solo = seq.audioTracks.some((t) => t.solo && !t.muted);
  for (const track of seq.audioTracks) {
    if (track.muted || (solo && !track.solo)) continue;
    const clips = track.clips;
    for (let i = 0; i < clips.length; i++) {
      const c = clips[i]!;
      if (c.type !== "media" || !c.enabled || c.stream !== "audio") continue;
      const r = activeRange(c, clips[i + 1]);
      if (r.end <= lo || r.start >= hi) continue;
      fn(c);
    }
  }
}

/** A one-clip sequence that plays an asset's audio from 0 (source monitor). */
function sourceSequence(asset: MediaAsset, sampleRate: number): Sequence {
  const zero = { value: 0 };
  return {
    id: `__source_${asset.id}`, name: "source",
    settings: { width: 16, height: 16, fps: { num: 30, den: 1 }, sampleRate, audioChannels: 2, colorSpace: "rec709", background: [0, 0, 0, 1] },
    videoTracks: [],
    audioTracks: [{
      id: "a", kind: "audio", name: "A", muted: false, solo: false, locked: false,
      clips: [{
        id: `src_${asset.id}`, type: "media", name: asset.name, start: 0, duration: Math.max(1, asset.duration), enabled: true, effects: [],
        mediaId: asset.id, sourceIn: 0, speed: 1, timeInterpolation: "nearest", stream: "audio",
        audio: { gainDb: zero, pan: zero, muted: false },
      }],
    }],
    markers: [],
  };
}
