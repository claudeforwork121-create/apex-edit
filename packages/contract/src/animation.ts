/**
 * Keyframe evaluation. Shared so the UI's inspector/graph editor and the
 * engine's renderer always agree on a parameter's value at any time.
 */
import type { Flicks } from "./time";
import type { Animatable, Keyframe, ParamValue } from "./project";

const isNumericArray = (v: unknown): v is number[] =>
  Array.isArray(v) && v.every((x) => typeof x === "number");

/** Strings made only of numbers and "," ";" separators (e.g. mask paths "x,y;x,y") interpolate per number. */
const NUM_LIST = /^\s*-?[\d.]+(?:e-?\d+)?(?:\s*[,;]\s*-?[\d.]+(?:e-?\d+)?)*\s*$/i;

const toComponents = (v: ParamValue): number[] | null => {
  if (typeof v === "number") return [v];
  if (isNumericArray(v)) return v;
  if (typeof v === "string" && NUM_LIST.test(v)) return v.split(/[,;]/).map(Number);
  return null; // boolean / other strings: not interpolatable
};

const fromComponents = (template: ParamValue, c: number[]): ParamValue => {
  if (typeof template === "number") return c[0]!;
  if (typeof template === "string") {
    const seps = template.match(/[,;]/g) ?? [];
    return c.map((x, i) => +x.toFixed(5) + (i < seps.length ? seps[i]! : "")).join("");
  }
  return c as ParamValue;
};

/** Solve cubic bezier x(s) = x for s in [0,1] (x monotonic). */
const solveBezierX = (x: number, x1: number, x2: number): number => {
  const bx = (s: number) => 3 * (1 - s) * (1 - s) * s * x1 + 3 * (1 - s) * s * s * x2 + s * s * s;
  const dbx = (s: number) =>
    3 * (1 - s) * (1 - s) * x1 + 6 * (1 - s) * s * (x2 - x1) + 3 * s * s * (1 - x2);
  let s = x;
  for (let i = 0; i < 8; i++) {
    const err = bx(s) - x;
    if (Math.abs(err) < 1e-7) return s;
    const d = dbx(s);
    if (Math.abs(d) < 1e-6) break;
    s -= err / d;
  }
  // Fallback: bisection.
  let lo = 0, hi = 1;
  s = x;
  for (let i = 0; i < 40; i++) {
    const v = bx(s);
    if (Math.abs(v - x) < 1e-7) break;
    if (v < x) lo = s; else hi = s;
    s = (lo + hi) / 2;
  }
  return s;
};

/** Auto (smooth) slope per component at keyframe i, in value-units per flick. */
const autoSlope = (keys: Keyframe[], i: number, comp: number): number => {
  const prev = keys[i - 1], next = keys[i + 1];
  if (!prev || !next) return 0; // ease at ends
  const pv = toComponents(prev.v), nv = toComponents(next.v);
  if (!pv || !nv) return 0;
  const dt = next.t - prev.t;
  return dt === 0 ? 0 : (nv[comp]! - pv[comp]!) / dt;
};

/** Value of an animatable parameter at time t (relative to its owner's start). */
export function evaluate<T extends ParamValue>(a: Animatable<T>, t: Flicks): T {
  const keys = a.keyframes;
  if (!keys || keys.length === 0) return a.value;
  if (keys.length === 1 || t <= keys[0]!.t) return keys[0]!.v;
  const last = keys[keys.length - 1]!;
  if (t >= last.t) return last.v;

  // Binary search for the segment [k0, k1] containing t.
  let lo = 0, hi = keys.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (keys[mid]!.t <= t) lo = mid; else hi = mid;
  }
  const k0 = keys[lo]!, k1 = keys[hi]!;
  const c0 = toComponents(k0.v), c1 = toComponents(k1.v);
  if (k0.interp === "hold" || !c0 || !c1 || c0.length !== c1.length) return k0.v;

  const seg = k1.t - k0.t;
  const u = seg === 0 ? 1 : (t - k0.t) / seg;
  if (k0.interp === "linear") {
    return fromComponents(k0.v, c0.map((v, i) => v + (c1[i]! - v) * u)) as T;
  }

  // Bezier: handles are [dt fraction of segment, dv in value units].
  const outDt = k0.outHandle?.[0] ?? 1 / 3;
  const inDt = k1.inHandle?.[0] ?? 1 / 3;
  const x1 = Math.min(Math.max(outDt, 0), 1);
  const x2 = 1 - Math.min(Math.max(inDt, 0), 1);
  const s = solveBezierX(u, x1, x2);
  const out = c0.map((v0, i) => {
    const v1 = c1[i]!;
    const outDv = k0.outHandle ? k0.outHandle[1] : autoSlope(keys as Keyframe[], lo, i) * seg * x1;
    const inDv = k1.inHandle ? k1.inHandle[1] : -autoSlope(keys as Keyframe[], hi, i) * seg * (1 - x2);
    const p1 = v0 + outDv;
    const p2 = v1 + inDv;
    const is = 1 - s;
    return is * is * is * v0 + 3 * is * is * s * p1 + 3 * is * s * s * p2 + s * s * s * v1;
  });
  return fromComponents(k0.v, out) as T;
}

export const isAnimated = (a: Animatable | undefined): boolean =>
  !!a && !!a.keyframes && a.keyframes.length > 0;

export const constant = <T extends ParamValue>(value: T): Animatable<T> => ({ value });

/* ------------------------------------------------------------------ */
/* Speed ramps (time remapping)                                        */
/* ------------------------------------------------------------------ */

/** Integration step for ramp tables: 1/960 s (exact in flicks). */
const RAMP_STEP: Flicks = 735_000;
const rampTables = new WeakMap<Animatable<number>, { t0: Flicks; cum: Float64Array }>();

/** Source-time offset (flicks) after `local` flicks of a ramped clip: the integral of speed from 0 to local. */
export function rampSourceOffset(ramp: Animatable<number>, local: Flicks): Flicks {
  const keys = ramp.keyframes;
  if (!keys || keys.length === 0) return Math.round(local * ramp.value);
  const k0 = keys[0]!, kN = keys[keys.length - 1]!;
  const v0 = k0.v as number, vN = kN.v as number;
  if (local <= k0.t) return Math.round(local * v0);
  let tab = rampTables.get(ramp);
  if (!tab) {
    const n = Math.max(1, Math.ceil((kN.t - k0.t) / RAMP_STEP));
    const cum = new Float64Array(n + 1);
    let prev = evaluate(ramp, k0.t) as number;
    for (let i = 1; i <= n; i++) {
      const t = Math.min(kN.t, k0.t + i * RAMP_STEP);
      const v = evaluate(ramp, t) as number;
      cum[i] = cum[i - 1]! + ((prev + v) / 2) * (t - Math.min(kN.t, k0.t + (i - 1) * RAMP_STEP));
      prev = v;
    }
    tab = { t0: k0.t, cum };
    rampTables.set(ramp, tab);
  }
  const before = k0.t * v0;
  const span = kN.t - k0.t;
  if (local >= kN.t) return Math.round(before + tab.cum[tab.cum.length - 1]! + (local - kN.t) * vN);
  const x = (local - k0.t) / RAMP_STEP;
  const i = Math.floor(x), f = x - i;
  const a = tab.cum[i]!, b = tab.cum[Math.min(i + 1, tab.cum.length - 1)]!;
  void span;
  return Math.round(before + a + (b - a) * f);
}

/** Source time shown at timeline time t for a media clip (handles speed and speed ramps). */
export function clipSourceTime(clip: { start: Flicks; sourceIn: Flicks; speed: number; speedRamp?: Animatable<number> }, t: Flicks): Flicks {
  const local = t - clip.start;
  return clip.sourceIn + (clip.speedRamp ? rampSourceOffset(clip.speedRamp, local) : Math.round(local * clip.speed));
}

/** Instantaneous playback rate of a clip at timeline time t. */
export function clipRateAt(clip: { start: Flicks; speed: number; speedRamp?: Animatable<number> }, t: Flicks): number {
  return clip.speedRamp ? (evaluate(clip.speedRamp, t - clip.start) as number) : clip.speed;
}
