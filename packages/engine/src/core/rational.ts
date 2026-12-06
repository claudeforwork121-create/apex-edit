/** Rational frame-rate helpers. */
import { COMMON_FRAME_RATES, type Rational } from "@apex/contract";

const gcd = (a: number, b: number): number => {
  a = Math.abs(a); b = Math.abs(b);
  while (b) { const t = b; b = a % b; a = t; }
  return a || 1;
};

export const reduce = (r: Rational): Rational => {
  if (!Number.isFinite(r.num) || !Number.isFinite(r.den) || r.den === 0) return { num: 0, den: 1 };
  const g = gcd(r.num, r.den);
  const sign = r.den < 0 ? -1 : 1;
  return { num: (sign * r.num) / g, den: (sign * r.den) / g };
};

/** Parse ffprobe-style "30000/1001" or "29.97". Returns null for 0/0 and garbage. */
export function parseRational(s: string | undefined | null): Rational | null {
  if (!s) return null;
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*(?:\/\s*(-?\d+(?:\.\d+)?))?\s*$/.exec(s);
  if (!m) return null;
  const num = Number(m[1]);
  const den = m[2] !== undefined ? Number(m[2]) : 1;
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0 || num === 0) return null;
  if (Number.isInteger(num) && Number.isInteger(den)) return reduce({ num, den });
  return fromDecimal(num / den);
}

/** Best rational for a decimal frame rate, preferring the NTSC /1001 family. */
export function fromDecimal(fps: number): Rational {
  const snapped = snapToCommon({ num: fps * 1_000_000, den: 1_000_000 }, 0.0005);
  if (snapped) return snapped;
  const ntsc = Math.round(fps * 1.001);
  if (Math.abs(ntsc / 1.001 - fps) < 0.0005 * fps) return reduce({ num: ntsc * 1000, den: 1001 });
  if (Math.abs(Math.round(fps) - fps) < 1e-6) return { num: Math.round(fps), den: 1 };
  return reduce({ num: Math.round(fps * 1000), den: 1000 });
}

/** Snap to a common rate if within relative tolerance; otherwise null. */
export function snapToCommon(r: Rational, relTol = 0.002): Rational | null {
  const v = r.num / r.den;
  if (!Number.isFinite(v) || v <= 0) return null;
  let best: Rational | null = null;
  let bestErr = Infinity;
  for (const { fps } of COMMON_FRAME_RATES) {
    const err = Math.abs(fps.num / fps.den - v) / v;
    if (err < bestErr) { bestErr = err; best = fps; }
  }
  // 90 fps is used by some action cams but isn't in the contract table.
  const extra: Rational[] = [{ num: 90, den: 1 }, { num: 90000, den: 1001 }, { num: 240, den: 1 }, { num: 240000, den: 1001 }, { num: 15, den: 1 }];
  for (const fps of extra) {
    const err = Math.abs(fps.num / fps.den - v) / v;
    if (err < bestErr) { bestErr = err; best = fps; }
  }
  return best && bestErr <= relTol ? { ...best } : null;
}

export const rationalEquals = (a: Rational, b: Rational): boolean => a.num * b.den === b.num * a.den;

export const toNumber = (r: Rational): number => r.num / r.den;
