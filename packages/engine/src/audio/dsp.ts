/**
 * Audio effect DSP (stereo, in place, block based). Each processor keeps its
 * own state; the mixer creates one per effect instance and resets it on seeks.
 */
import type { ParamValue } from "@apex/contract";

export type Params = Record<string, ParamValue>;
const num = (p: Params, k: string, d: number): number => { const v = p[k]; return typeof v === "number" && Number.isFinite(v) ? v : d; };
export const dbToGain = (db: number): number => Math.pow(10, db / 20);
export const gainToDb = (g: number): number => (g > 1e-9 ? 20 * Math.log10(g) : -180);

export interface Processor {
  process(l: Float32Array, r: Float32Array, n: number, p: Params): void;
  reset(): void;
}

/* ------------------------------- biquad ------------------------------- */

export type BiquadType = "lowshelf" | "highshelf" | "peak" | "highpass" | "lowpass";

export class Biquad {
  b0 = 1; b1 = 0; b2 = 0; a1 = 0; a2 = 0;
  private z1l = 0; private z2l = 0; private z1r = 0; private z2r = 0;
  private key = "";

  /** RBJ cookbook coefficients. */
  set(type: BiquadType, f: number, q: number, gainDb: number, sr: number): void {
    const key = `${type}|${f}|${q}|${gainDb}|${sr}`;
    if (key === this.key) return;
    this.key = key;
    const w = (2 * Math.PI * Math.min(f, sr * 0.49)) / sr;
    const cw = Math.cos(w), sw = Math.sin(w);
    const A = Math.pow(10, gainDb / 40);
    const alpha = sw / (2 * Math.max(0.05, q));
    let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
    switch (type) {
      case "peak":
        b0 = 1 + alpha * A; b1 = -2 * cw; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cw; a2 = 1 - alpha / A; break;
      case "lowshelf": {
        const s = 2 * Math.sqrt(A) * alpha;
        b0 = A * ((A + 1) - (A - 1) * cw + s); b1 = 2 * A * ((A - 1) - (A + 1) * cw); b2 = A * ((A + 1) - (A - 1) * cw - s);
        a0 = (A + 1) + (A - 1) * cw + s; a1 = -2 * ((A - 1) + (A + 1) * cw); a2 = (A + 1) + (A - 1) * cw - s; break;
      }
      case "highshelf": {
        const s = 2 * Math.sqrt(A) * alpha;
        b0 = A * ((A + 1) + (A - 1) * cw + s); b1 = -2 * A * ((A - 1) + (A + 1) * cw); b2 = A * ((A + 1) + (A - 1) * cw - s);
        a0 = (A + 1) - (A - 1) * cw + s; a1 = 2 * ((A - 1) - (A + 1) * cw); a2 = (A + 1) - (A - 1) * cw - s; break;
      }
      case "highpass":
        b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = (1 + cw) / 2; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
      default:
        b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
    }
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = a1 / a0; this.a2 = a2 / a0;
  }

  /** Transposed direct form II. */
  run(l: Float32Array, r: Float32Array, n: number): void {
    const { b0, b1, b2, a1, a2 } = this;
    let z1l = this.z1l, z2l = this.z2l, z1r = this.z1r, z2r = this.z2r;
    for (let i = 0; i < n; i++) {
      const xl = l[i]!, xr = r[i]!;
      const yl = b0 * xl + z1l; z1l = b1 * xl - a1 * yl + z2l; z2l = b2 * xl - a2 * yl; l[i] = yl;
      const yr = b0 * xr + z1r; z1r = b1 * xr - a1 * yr + z2r; z2r = b2 * xr - a2 * yr; r[i] = yr;
    }
    this.z1l = z1l; this.z2l = z2l; this.z1r = z1r; this.z2r = z2r;
  }

  reset(): void { this.z1l = this.z2l = this.z1r = this.z2r = 0; }
}

/* ------------------------------ processors ------------------------------ */

class Eq3 implements Processor {
  private lo = new Biquad(); private mid = new Biquad(); private hi = new Biquad();
  constructor(private sr: number) {}
  process(l: Float32Array, r: Float32Array, n: number, p: Params): void {
    const gl = num(p, "low", 0), gm = num(p, "mid", 0), gh = num(p, "high", 0);
    if (gl) { this.lo.set("lowshelf", 250, 0.707, gl, this.sr); this.lo.run(l, r, n); }
    if (gm) { this.mid.set("peak", 1000, 0.8, gm, this.sr); this.mid.run(l, r, n); }
    if (gh) { this.hi.set("highshelf", 4000, 0.707, gh, this.sr); this.hi.run(l, r, n); }
  }
  reset(): void { this.lo.reset(); this.mid.reset(); this.hi.reset(); }
}

class ParametricEq implements Processor {
  private hp = new Biquad(); private b1 = new Biquad(); private b2 = new Biquad(); private hs = new Biquad();
  constructor(private sr: number) {}
  process(l: Float32Array, r: Float32Array, n: number, p: Params): void {
    const lc = num(p, "lowCut", 20);
    if (lc > 21) { this.hp.set("highpass", lc, 0.707, 0, this.sr); this.hp.run(l, r, n); }
    const g1 = num(p, "g1", 0), g2 = num(p, "g2", 0), hg = num(p, "highGain", 0);
    if (g1) { this.b1.set("peak", num(p, "f1", 250), num(p, "q1", 1), g1, this.sr); this.b1.run(l, r, n); }
    if (g2) { this.b2.set("peak", num(p, "f2", 2500), num(p, "q2", 1), g2, this.sr); this.b2.run(l, r, n); }
    if (hg) { this.hs.set("highshelf", num(p, "highShelf", 8000), 0.707, hg, this.sr); this.hs.run(l, r, n); }
  }
  reset(): void { this.hp.reset(); this.b1.reset(); this.b2.reset(); this.hs.reset(); }
}

/** Feed-forward RMS-ish compressor with soft knee. */
class Compressor implements Processor {
  private env = 0;
  constructor(private sr: number) {}
  process(l: Float32Array, r: Float32Array, n: number, p: Params): void {
    const th = num(p, "threshold", -18), ratio = Math.max(1, num(p, "ratio", 4)), knee = Math.max(0, num(p, "knee", 6));
    const atk = Math.exp(-1 / (Math.max(0.1, num(p, "attack", 10)) * 0.001 * this.sr));
    const rel = Math.exp(-1 / (Math.max(1, num(p, "release", 100)) * 0.001 * this.sr));
    const makeup = dbToGain(num(p, "makeup", 0));
    let env = this.env;
    for (let i = 0; i < n; i++) {
      const x = Math.max(Math.abs(l[i]!), Math.abs(r[i]!));
      env = x > env ? atk * env + (1 - atk) * x : rel * env + (1 - rel) * x;
      const lvl = gainToDb(env);
      const over = lvl - th;
      let red = 0;
      if (2 * over < -knee) red = 0;
      else if (2 * Math.abs(over) <= knee && knee > 0) red = ((1 / ratio - 1) * (over + knee / 2) ** 2) / (2 * knee);
      else red = (1 / ratio - 1) * over;
      const g = dbToGain(red) * makeup;
      l[i] = l[i]! * g; r[i] = r[i]! * g;
    }
    this.env = env;
  }
  reset(): void { this.env = 0; }
}

/** Look-ahead (1.5 ms) brickwall limiter. */
class Limiter implements Processor {
  private delayL: Float32Array; private delayR: Float32Array; private pos = 0; private gain = 1;
  private readonly look: number;
  constructor(private sr: number) {
    this.look = Math.max(1, Math.round(sr * 0.0015));
    this.delayL = new Float32Array(this.look); this.delayR = new Float32Array(this.look);
  }
  process(l: Float32Array, r: Float32Array, n: number, p: Params): void {
    const ceil = dbToGain(num(p, "ceiling", -1)), inG = dbToGain(num(p, "input", 0));
    const rel = Math.exp(-1 / (Math.max(1, num(p, "release", 50)) * 0.001 * this.sr));
    const atk = Math.exp(-1 / this.look);
    let g = this.gain;
    for (let i = 0; i < n; i++) {
      const xl = l[i]! * inG, xr = r[i]! * inG;
      const pk = Math.max(Math.abs(xl), Math.abs(xr));
      const target = pk > ceil ? ceil / pk : 1;
      g = target < g ? atk * g + (1 - atk) * target : rel * g + (1 - rel) * target;
      const dl = this.delayL[this.pos]!, dr = this.delayR[this.pos]!;
      this.delayL[this.pos] = xl; this.delayR[this.pos] = xr;
      this.pos = (this.pos + 1) % this.look;
      let ol = dl * g, or = dr * g;
      // Hard safety clip at the ceiling (catches attack overshoot).
      if (ol > ceil) ol = ceil; else if (ol < -ceil) ol = -ceil;
      if (or > ceil) or = ceil; else if (or < -ceil) or = -ceil;
      l[i] = ol; r[i] = or;
    }
    this.gain = g;
  }
  reset(): void { this.delayL.fill(0); this.delayR.fill(0); this.pos = 0; this.gain = 1; }
}

class Comb {
  private buf: Float32Array; private i = 0; private store = 0;
  constructor(size: number) { this.buf = new Float32Array(size); }
  run(x: number, fb: number, damp: number): number {
    const y = this.buf[this.i]!;
    this.store = y * (1 - damp) + this.store * damp;
    this.buf[this.i] = x + this.store * fb;
    if (++this.i >= this.buf.length) this.i = 0;
    return y;
  }
  reset(): void { this.buf.fill(0); this.store = 0; this.i = 0; }
}
class Allpass {
  private buf: Float32Array; private i = 0;
  constructor(size: number) { this.buf = new Float32Array(size); }
  run(x: number): number {
    const b = this.buf[this.i]!;
    this.buf[this.i] = x + b * 0.5;
    if (++this.i >= this.buf.length) this.i = 0;
    return b - x;
  }
  reset(): void { this.buf.fill(0); this.i = 0; }
}

/** Freeverb-style reverb with pre-delay. */
class Reverb implements Processor {
  private cl: Comb[]; private cr: Comb[]; private al: Allpass[]; private ar: Allpass[];
  private preL: Float32Array; private preR: Float32Array; private pi = 0;
  constructor(private sr: number) {
    const k = sr / 44100;
    const combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
    const aps = [556, 441, 341, 225];
    this.cl = combs.map((c) => new Comb(Math.round(c * k)));
    this.cr = combs.map((c) => new Comb(Math.round((c + 23) * k)));
    this.al = aps.map((a) => new Allpass(Math.round(a * k)));
    this.ar = aps.map((a) => new Allpass(Math.round((a + 23) * k)));
    this.preL = new Float32Array(Math.ceil(sr * 0.21)); this.preR = new Float32Array(Math.ceil(sr * 0.21));
  }
  process(l: Float32Array, r: Float32Array, n: number, p: Params): void {
    const mix = num(p, "mix", 25) / 100, room = num(p, "room", 60) / 100, damp = (num(p, "damping", 50) / 100) * 0.4;
    const width = num(p, "width", 100) / 100;
    const fb = 0.7 + room * 0.28;
    const pd = Math.min(this.preL.length - 1, Math.round((num(p, "preDelay", 20) / 1000) * this.sr));
    const w1 = width / 2 + 0.5, w2 = (1 - width) / 2;
    for (let i = 0; i < n; i++) {
      const dl = l[i]!, dr = r[i]!;
      this.preL[this.pi] = dl; this.preR[this.pi] = dr;
      const ri = (this.pi - pd + this.preL.length) % this.preL.length;
      this.pi = (this.pi + 1) % this.preL.length;
      const input = (this.preL[ri]! + this.preR[ri]!) * 0.015;
      let ol = 0, or = 0;
      for (let c = 0; c < this.cl.length; c++) { ol += this.cl[c]!.run(input, fb, damp); or += this.cr[c]!.run(input, fb, damp); }
      for (let a = 0; a < this.al.length; a++) { ol = this.al[a]!.run(ol); or = this.ar[a]!.run(or); }
      const wl = ol * w1 + or * w2, wr = or * w1 + ol * w2;
      l[i] = dl * (1 - mix) + wl * mix * 3;
      r[i] = dr * (1 - mix) + wr * mix * 3;
    }
  }
  reset(): void {
    for (const c of [...this.cl, ...this.cr]) c.reset();
    for (const a of [...this.al, ...this.ar]) a.reset();
    this.preL.fill(0); this.preR.fill(0); this.pi = 0;
  }
}

/**
 * Noise reduction: a downward expander that tracks the noise floor (minimum of
 * a slow envelope) and attenuates signal near it by up to `reduction` dB.
 */
class Denoise implements Processor {
  private env = 0; private floor = 1e-3; private g = 1;
  constructor(private sr: number) {}
  process(l: Float32Array, r: Float32Array, n: number, p: Params): void {
    const maxRed = dbToGain(-Math.max(0, num(p, "reduction", 12)));
    const sens = num(p, "sensitivity", 50) / 100;
    const envA = Math.exp(-1 / (0.01 * this.sr));
    const floorUp = Math.exp(-1 / (2.0 * this.sr)); // floor rises slowly
    const gA = Math.exp(-1 / (0.005 * this.sr)), gR = Math.exp(-1 / (0.08 * this.sr));
    const ratio = 1 + sens * 6;
    let env = this.env, floor = this.floor, g = this.g;
    for (let i = 0; i < n; i++) {
      const x = Math.max(Math.abs(l[i]!), Math.abs(r[i]!));
      env = envA * env + (1 - envA) * x;
      floor = env < floor ? env : floorUp * floor + (1 - floorUp) * env;
      const th = Math.max(1e-6, floor * (2 + sens * 6));
      let target = 1;
      if (env < th) target = Math.max(maxRed, Math.pow(Math.max(env, 1e-9) / th, ratio - 1));
      g = target < g ? gA * g + (1 - gA) * target : gR * g + (1 - gR) * target;
      l[i] = l[i]! * g; r[i] = r[i]! * g;
    }
    this.env = env; this.floor = floor; this.g = g;
  }
  reset(): void { this.env = 0; this.floor = 1e-3; this.g = 1; }
}

class Gain implements Processor {
  process(l: Float32Array, r: Float32Array, n: number, p: Params): void {
    const g = dbToGain(num(p, "gain", 0));
    if (g === 1) return;
    for (let i = 0; i < n; i++) { l[i] = l[i]! * g; r[i] = r[i]! * g; }
  }
  reset(): void { /* stateless */ }
}

class Delay implements Processor {
  private bl: Float32Array; private br: Float32Array; private i = 0;
  constructor(private sr: number) { this.bl = new Float32Array(Math.ceil(sr * 2.05)); this.br = new Float32Array(Math.ceil(sr * 2.05)); }
  process(l: Float32Array, r: Float32Array, n: number, p: Params): void {
    const d = Math.max(1, Math.min(this.bl.length - 1, Math.round((num(p, "time", 250) / 1000) * this.sr)));
    const fb = Math.min(0.95, num(p, "feedback", 30) / 100), mix = num(p, "mix", 25) / 100;
    const len = this.bl.length;
    for (let k = 0; k < n; k++) {
      const ri = (this.i - d + len) % len;
      const yl = this.bl[ri]!, yr = this.br[ri]!;
      this.bl[this.i] = l[k]! + yl * fb; this.br[this.i] = r[k]! + yr * fb;
      this.i = (this.i + 1) % len;
      l[k] = l[k]! * (1 - mix) + yl * mix; r[k] = r[k]! * (1 - mix) + yr * mix;
    }
  }
  reset(): void { this.bl.fill(0); this.br.fill(0); this.i = 0; }
}

export function createProcessor(type: string, sr: number): Processor | null {
  switch (type) {
    case "audio.eq3": return new Eq3(sr);
    case "audio.parametric-eq": return new ParametricEq(sr);
    case "audio.compressor": return new Compressor(sr);
    case "audio.limiter": return new Limiter(sr);
    case "audio.reverb": return new Reverb(sr);
    case "audio.denoise": return new Denoise(sr);
    case "audio.gain": return new Gain();
    case "audio.delay": return new Delay(sr);
    default: return null;
  }
}
