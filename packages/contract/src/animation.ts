/**
 * Keyframe evaluation. Shared so the UI's inspector/graph editor and the
 * engine's renderer always agree on a parameter's value at any time.
 */
import type { Flicks } from "./time";
import type { Animatable, Keyframe, ParamValue } from "./project";

const isNumericArray = (v: unknown): v is number[] =>
  Array.isArray(v) && v.every((x) => typeof x === "number");

const toComponents = (v: ParamValue): number[] | null => {
  if (typeof v === "number") return [v];
  if (isNumericArray(v)) return v;
  return null; // boolean / string: not interpolatable
};

const fromComponents = (template: ParamValue, c: number[]): ParamValue =>
  typeof template === "number" ? c[0]! : (c as ParamValue);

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
