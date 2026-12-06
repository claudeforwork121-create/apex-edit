/**
 * Timeline audio mixer: sample-exact clip placement (flicks divide every audio
 * rate exactly), speed/rate resampling, clip and track gain/pan with
 * automation, crossfade transitions and per-clip effect DSP. Pure apart from
 * the injected PCM provider, so placement is unit-tested.
 */
import { evaluate, FLICKS_PER_SECOND, type Clip, type Id, type MediaClip, type Sequence, type SequenceClip, type Track, clipSourceTime } from "@apex/contract";
import { clipEnd, transitionWindow } from "../core/timeline";
import { crossfadeGains } from "../effects/transitions";
import { createProcessor, dbToGain, type Processor } from "./dsp";

export interface PcmProvider {
  /** Frames per chunk (interleaved stereo float32 chunks). */
  readonly chunkFrames: number;
  /** Chunk `index` of an asset's conformed PCM, or null when not loaded yet (starts loading). */
  chunk(mediaId: Id, index: number): Float32Array | null;
  /** Total frames of the asset's conformed PCM (null while unknown). */
  frames(mediaId: Id): number | null;
}

export interface MixClipInfo { mediaId: Id; hasAudio: boolean }

/** Balance law used for clip and track pan (stereo sources). */
export function panGains(pan: number): [number, number] {
  const p = Math.max(-1, Math.min(1, pan));
  return [p > 0 ? 1 - p : 1, p < 0 ? 1 + p : 1];
}

const audibleTracks = (tracks: readonly Track[]): Track[] => {
  const solo = tracks.some((t) => t.solo && !t.muted);
  return tracks.filter((t) => !t.muted && (!solo || t.solo));
};

export class Mixer {
  private fx = new Map<string, Processor>();
  private fxSeen = new Set<string>();
  private l: Float32Array;
  private r: Float32Array;
  readonly flicksPerSample: number;
  /** Media lookup (asset has an audio stream?). */
  hasAudio: (mediaId: Id) => boolean = () => true;
  /** A chunk was missing while mixing (the caller may want to report under-runs). */
  missed = 0;
  /** Sequence lookup for nested sequence clips. */
  sequence: (id: Id) => Sequence | undefined = () => undefined;
  /** Sequences being mixed above this one (cycle guard for nesting). */
  private chain: Id[] = [];
  private child: Mixer | null = null;
  private nl = new Float32Array(0);
  private nr = new Float32Array(0);

  constructor(readonly sampleRate: number, private readonly pcm: PcmProvider, maxBlock = 4096) {
    this.flicksPerSample = FLICKS_PER_SECOND / sampleRate;
    this.l = new Float32Array(maxBlock);
    this.r = new Float32Array(maxBlock);
  }

  /** Forget DSP state (seek / discontinuity). */
  reset(): void { for (const p of this.fx.values()) p.reset(); this.child?.reset(); }

  /**
   * Mix n output frames starting at timeline sample position `pos` (may be
   * fractional), advancing `rate` timeline samples per output frame.
   */
  render(seq: Sequence | null, pos: number, rate: number, outL: Float32Array, outR: Float32Array, n: number): void {
    outL.fill(0, 0, n); outR.fill(0, 0, n);
    this.missed = 0;
    if (!seq || n <= 0) return;
    if (n > this.l.length) { this.l = new Float32Array(n); this.r = new Float32Array(n); }
    const fps = this.flicksPerSample;
    const t0 = pos * fps, t1 = (pos + rate * n) * fps;
    const lo = Math.min(t0, t1), hi = Math.max(t0, t1);
    this.fxSeen.clear();
    for (const track of audibleTracks(seq.audioTracks)) {
      const [tl, tr] = panGains(track.pan ?? 0);
      const tg = dbToGain(track.gainDb ?? 0);
      const clips = track.clips;
      for (let i = 0; i < clips.length; i++) {
        const c = clips[i]!;
        if ((c.type !== "media" && c.type !== "sequence") || !c.enabled || c.audio?.muted || c.stream !== "audio") continue;
        const next = clips[i + 1];
        const range = activeRange(c, next);
        if (range.end <= lo || range.start >= hi + fps) continue;
        if (c.type === "sequence") {
          if (!this.renderNested(seq, c, next, range, pos, rate, n)) continue;
        } else {
          if (!this.hasAudio(c.mediaId)) continue;
          if (!this.renderClip(c, next, range, pos, rate, n)) continue;
        }
        for (let k = 0; k < n; k++) {
          outL[k] = outL[k]! + this.l[k]! * tg * tl;
          outR[k] = outR[k]! + this.r[k]! * tg * tr;
        }
      }
    }
    // Drop DSP state for effects no longer on the timeline.
    if (this.fx.size > this.fxSeen.size) for (const k of [...this.fx.keys()]) if (!this.fxSeen.has(k)) this.fx.delete(k);
  }

  /** Clip audio into this.l / this.r; false when silent. */
  private renderClip(c: MediaClip, next: Clip | undefined, range: { start: number; end: number }, pos: number, rate: number, n: number): boolean {
    const fps = this.flicksPerSample;
    const L = this.l, R = this.r;
    const total = this.pcm.frames(c.mediaId);
    const cf = this.pcm.chunkFrames;
    let chunkIdx = -1;
    let chunk: Float32Array | null = null;
    let any = false;
    const read = (frame: number, ch: 0 | 1): number => {
      const ci = Math.floor(frame / cf);
      if (ci !== chunkIdx) { chunkIdx = ci; chunk = this.pcm.chunk(c.mediaId, ci); if (!chunk) this.missed++; }
      if (!chunk) return 0;
      const o = (frame - ci * cf) * 2 + ch;
      return o < chunk.length ? chunk[o]! : 0;
    };
    // Gain/pan automation evaluated at block edges and ramped.
    const localA = pos * fps - c.start, localB = (pos + rate * n) * fps - c.start;
    const gA = dbToGain(c.audio ? evaluate(c.audio.gainDb, localA) : 0), gB = dbToGain(c.audio ? evaluate(c.audio.gainDb, localB) : 0);
    const pA = c.audio ? evaluate(c.audio.pan, localA) : 0, pB = c.audio ? evaluate(c.audio.pan, localB) : 0;
    const inWin = c.transitionIn && c.transitionIn.duration > 0 ? transitionWindow(c) : null;
    const outWin = next && next.enabled && next.start === clipEnd(c) && next.transitionIn && next.transitionIn.duration > 0 ? transitionWindow(next) : null;
    const sourceStart = c.sourceIn / fps; // in source samples
    for (let k = 0; k < n; k++) {
      const tlS = pos + rate * k; // timeline samples
      const t = tlS * fps; // flicks
      if (t < range.start || t >= range.end) { L[k] = 0; R[k] = 0; continue; }
      const src = c.speedRamp ? clipSourceTime(c, t) / fps : sourceStart + (tlS - c.start / fps) * c.speed;
      if (src < 0 || (total !== null && src >= total - 1)) { L[k] = 0; R[k] = 0; continue; }
      const f0 = Math.floor(src);
      const fr = src - f0;
      let sl: number, sr: number;
      if (fr < 1e-9) { sl = read(f0, 0); sr = read(f0, 1); }
      else {
        sl = read(f0, 0) * (1 - fr) + read(f0 + 1, 0) * fr;
        sr = read(f0, 1) * (1 - fr) + read(f0 + 1, 1) * fr;
      }
      const a = n > 1 ? k / (n - 1) : 0;
      let g = gA + (gB - gA) * a;
      if (inWin && t < inWin.end) g *= crossfadeGains(c.transitionIn!.type, (t - inWin.start) / Math.max(1, inWin.end - inWin.start))[1];
      if (outWin && t >= outWin.start) g *= crossfadeGains(next!.transitionIn!.type, (t - outWin.start) / Math.max(1, outWin.end - outWin.start))[0];
      const [pl, pr] = panGains(pA + (pB - pA) * a);
      L[k] = sl * g * pl;
      R[k] = sr * g * pr;
      any = true;
    }
    if (!any) return false;
    this.clipEffects(c, localA, n);
    return true;
  }

  /** A nested sequence's mix into this.l / this.r, with the clip's gain, pan, fades and effects; false when silent. */
  private renderNested(parent: Sequence, c: SequenceClip, next: Clip | undefined, range: { start: number; end: number }, pos: number, rate: number, n: number): boolean {
    const nested = this.sequence(c.sequenceId);
    const chain = this.chain.length ? this.chain : [parent.id];
    if (!nested || chain.includes(nested.id) || chain.length > 8) return false;
    const fps = this.flicksPerSample;
    if (!this.child) {
      this.child = new Mixer(this.sampleRate, this.pcm, Math.max(n, this.l.length));
      this.child.hasAudio = this.hasAudio;
    }
    this.child.sequence = this.sequence;
    this.child.chain = [...chain, nested.id];
    if (this.nl.length < n) { this.nl = new Float32Array(n); this.nr = new Float32Array(n); }
    // Timeline samples → nested-sequence samples (same rate).
    this.child.render(nested, pos + (c.sourceIn - c.start) / fps, rate, this.nl, this.nr, n);
    this.missed += this.child.missed;
    const L = this.l, R = this.r;
    const localA = pos * fps - c.start, localB = (pos + rate * n) * fps - c.start;
    const gA = dbToGain(c.audio ? evaluate(c.audio.gainDb, localA) : 0), gB = dbToGain(c.audio ? evaluate(c.audio.gainDb, localB) : 0);
    const pA = c.audio ? evaluate(c.audio.pan, localA) : 0, pB = c.audio ? evaluate(c.audio.pan, localB) : 0;
    const inWin = c.transitionIn && c.transitionIn.duration > 0 ? transitionWindow(c) : null;
    const outWin = next && next.enabled && next.start === clipEnd(c) && next.transitionIn && next.transitionIn.duration > 0 ? transitionWindow(next) : null;
    let any = false;
    for (let k = 0; k < n; k++) {
      const t = (pos + rate * k) * fps;
      if (t < range.start || t >= range.end) { L[k] = 0; R[k] = 0; continue; }
      const a = n > 1 ? k / (n - 1) : 0;
      let g = gA + (gB - gA) * a;
      if (inWin && t < inWin.end) g *= crossfadeGains(c.transitionIn!.type, (t - inWin.start) / Math.max(1, inWin.end - inWin.start))[1];
      if (outWin && t >= outWin.start) g *= crossfadeGains(next!.transitionIn!.type, (t - outWin.start) / Math.max(1, outWin.end - outWin.start))[0];
      const [pl, pr] = panGains(pA + (pB - pA) * a);
      L[k] = this.nl[k]! * g * pl;
      R[k] = this.nr[k]! * g * pr;
      if (L[k] !== 0 || R[k] !== 0) any = true;
    }
    if (!any) return false;
    this.clipEffects(c, localA, n);
    return true;
  }

  private clipEffects(c: Clip, localA: number, n: number): void {
    const L = this.l, R = this.r;
    for (const e of c.effects) {
      if (!e.enabled) continue;
      const key = `${c.id}|${e.id}`;
      let p = this.fx.get(key);
      if (p === undefined) {
        const made = createProcessor(e.type, this.sampleRate);
        if (!made) continue;
        p = made;
        this.fx.set(key, p);
      }
      this.fxSeen.add(key);
      const params: Record<string, import("@apex/contract").ParamValue> = {};
      for (const [k, a] of Object.entries(e.params)) params[k] = evaluate(a, localA);
      p.process(L, R, n, params);
    }
  }
}

/** Timeline span (flicks) where a clip is audible, including transition handles. */
export function activeRange(c: Clip, next: Clip | undefined): { start: number; end: number } {
  let start = c.start, end = clipEnd(c);
  if (c.transitionIn && c.transitionIn.duration > 0) start = Math.min(start, transitionWindow(c).start);
  if (next && next.enabled && next.start === end && next.transitionIn && next.transitionIn.duration > 0) end = Math.max(end, transitionWindow(next).end);
  return { start, end };
}
