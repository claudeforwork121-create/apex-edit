/**
 * Point/region tracker: zero-mean normalised cross-correlation (ZNCC) template
 * matching, coarse-to-fine on a two-level pyramid, with sub-pixel peak fitting.
 *
 * Drift control: every frame is matched against the previous frame's pattern
 * (follows gradual changes in light and shape), then re-anchored to the
 * reference pattern from the first frame whenever that still matches well.
 * Pure TypeScript with no DOM use, so it is unit-tested in Node.
 */

export interface Gray { w: number; h: number; d: Float32Array }

/** Rec. 709 luma from RGBA bytes. */
export function grayFromRgba(rgba: ArrayLike<number>, w: number, h: number): Gray {
  const d = new Float32Array(w * h);
  for (let i = 0, j = 0; i < d.length; i++, j += 4) d[i] = 0.2126 * rgba[j]! + 0.7152 * rgba[j + 1]! + 0.0722 * rgba[j + 2]!;
  return { w, h, d };
}

/** Half resolution (2x2 box filter). */
export function halfSize(g: Gray): Gray {
  const w = Math.max(1, g.w >> 1), h = Math.max(1, g.h >> 1);
  const d = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const r0 = Math.min(g.h - 1, y * 2) * g.w, r1 = Math.min(g.h - 1, y * 2 + 1) * g.w;
    for (let x = 0; x < w; x++) {
      const x0 = Math.min(g.w - 1, x * 2), x1 = Math.min(g.w - 1, x * 2 + 1);
      d[y * w + x] = (g.d[r0 + x0]! + g.d[r0 + x1]! + g.d[r1 + x0]! + g.d[r1 + x1]!) * 0.25;
    }
  }
  return { w, h, d };
}

function bilinear(g: Gray, x: number, y: number): number {
  const cx = Math.min(g.w - 1, Math.max(0, x)), cy = Math.min(g.h - 1, Math.max(0, y));
  const x0 = Math.floor(cx), y0 = Math.floor(cy), x1 = Math.min(g.w - 1, x0 + 1), y1 = Math.min(g.h - 1, y0 + 1);
  const fx = cx - x0, fy = cy - y0;
  const a = g.d[y0 * g.w + x0]!, b = g.d[y0 * g.w + x1]!, c = g.d[y1 * g.w + x0]!, d = g.d[y1 * g.w + x1]!;
  return (a + (b - a) * fx) + ((c + (d - c) * fx) - (a + (b - a) * fx)) * fy;
}

/** Zero-mean, unit-norm pattern. `flat` when it has no texture to lock onto. */
interface Template { w: number; h: number; v: Float32Array; flat: boolean }

const odd = (n: number) => { const r = Math.max(3, Math.round(n)); return r % 2 ? r : r + 1; };

function makeTemplate(g: Gray, cx: number, cy: number, w: number, h: number): Template {
  const v = new Float32Array(w * h);
  const ox = cx - (w - 1) / 2, oy = cy - (h - 1) / 2;
  let sum = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const s = bilinear(g, ox + x, oy + y); v[y * w + x] = s; sum += s; }
  const mean = sum / v.length;
  let ss = 0;
  for (let i = 0; i < v.length; i++) { v[i] = v[i]! - mean; ss += v[i]! * v[i]!; }
  const n = Math.sqrt(ss);
  // Under ~0.5 grey levels of RMS contrast there is nothing to match.
  const flat = n / Math.sqrt(v.length) < 0.5;
  if (n > 0) for (let i = 0; i < v.length; i++) v[i] = v[i]! / n;
  return { w, h, v, flat };
}

/** ZNCC of the template centred on integer pixel (x, y); -1 when it doesn't fit inside the image. */
function zncc(g: Gray, t: Template, x: number, y: number): number {
  const x0 = x - (t.w - 1) / 2, y0 = y - (t.h - 1) / 2;
  if (x0 < 0 || y0 < 0 || x0 + t.w > g.w || y0 + t.h > g.h) return -1;
  let s = 0, s2 = 0, st = 0;
  for (let j = 0; j < t.h; j++) {
    const row = (y0 + j) * g.w + x0, tr = j * t.w;
    for (let i = 0; i < t.w; i++) {
      const p = g.d[row + i]!;
      s += p; s2 += p * p; st += p * t.v[tr + i]!;
    }
  }
  const n = t.w * t.h;
  const varN = s2 - (s * s) / n; // Σ(p − mean)²
  if (varN <= 1e-6) return 0;
  // Σ(p − mean)·T = Σp·T because ΣT = 0.
  return st / Math.sqrt(varN);
}

interface Match { x: number; y: number; score: number }

/** Best integer match within ±(rx, ry) of (px, py), then a parabola fit for the sub-pixel peak. */
function searchAround(g: Gray, t: Template, px: number, py: number, rx: number, ry: number, subpixel: boolean): Match {
  const cx = Math.round(px), cy = Math.round(py);
  let best: Match = { x: cx, y: cy, score: -2 };
  for (let dy = -ry; dy <= ry; dy++) for (let dx = -rx; dx <= rx; dx++) {
    const s = zncc(g, t, cx + dx, cy + dy);
    if (s > best.score) best = { x: cx + dx, y: cy + dy, score: s };
  }
  if (!subpixel || best.score <= -1) return best;
  const fit = (a: number, b: number, c: number) => {
    if (a <= -1 || c <= -1) return 0;
    const den = a - 2 * b + c;
    return den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den)) : 0;
  };
  const ox = fit(zncc(g, t, best.x - 1, best.y), best.score, zncc(g, t, best.x + 1, best.y));
  const oy = fit(zncc(g, t, best.x, best.y - 1), best.score, zncc(g, t, best.x, best.y + 1));
  return { x: best.x + ox, y: best.y + oy, score: best.score };
}

/**
 * Lucas–Kanade translation refinement: starting near the ZNCC peak, solve for the
 * sub-pixel shift that best aligns the image with the template (both normalised
 * to zero mean and unit variance, so lighting changes don't bias it). Much more
 * accurate than a parabola fit on smooth textures. Null if it doesn't converge.
 */
function refineLK(g: Gray, t: Template, x: number, y: number): { x: number; y: number } | null {
  const n = t.w * t.h, tScale = Math.sqrt(n);
  const hw = (t.w - 1) / 2, hh = (t.h - 1) / 2;
  const I = new Float32Array(n), GX = new Float32Array(n), GY = new Float32Array(n);
  let cx = x, cy = y;
  for (let iter = 0; iter < 8; iter++) {
    if (cx - hw < 1 || cy - hh < 1 || cx + hw > g.w - 2 || cy + hh > g.h - 2) return null;
    let sum = 0, sum2 = 0;
    for (let j = 0, k = 0; j < t.h; j++) for (let i = 0; i < t.w; i++, k++) {
      const px = cx - hw + i, py = cy - hh + j;
      const v = bilinear(g, px, py);
      I[k] = v; sum += v; sum2 += v * v;
      GX[k] = (bilinear(g, px + 1, py) - bilinear(g, px - 1, py)) * 0.5;
      GY[k] = (bilinear(g, px, py + 1) - bilinear(g, px, py - 1)) * 0.5;
    }
    const mean = sum / n, sd = Math.sqrt(Math.max(1e-9, sum2 / n - mean * mean));
    let a = 0, b = 0, c = 0, ex = 0, ey = 0;
    for (let k = 0; k < n; k++) {
      const gx = GX[k]! / sd, gy = GY[k]! / sd;
      const e = t.v[k]! * tScale - (I[k]! - mean) / sd;
      a += gx * gx; b += gx * gy; c += gy * gy; ex += gx * e; ey += gy * e;
    }
    const det = a * c - b * b;
    if (!(det > 1e-9 * (a + c) * (a + c)) || det <= 0) return null;
    const dx = (c * ex - b * ey) / det, dy = (a * ey - b * ex) / det;
    cx += Math.max(-1, Math.min(1, dx));
    cy += Math.max(-1, Math.min(1, dy));
    if (Math.abs(cx - x) > 1.5 || Math.abs(cy - y) > 1.5) return null;
    if (dx * dx + dy * dy < 1e-6) break;
  }
  return { x: cx, y: cy };
}

/** Parabola peak, then Lucas–Kanade when it converges; the score is re-measured at the result. */
function preciseMatch(g: Gray, t: Template, m: Match): Match {
  const r = refineLK(g, t, m.x, m.y);
  return r ? { x: r.x, y: r.y, score: m.score } : m;
}

export interface TrackerOptions {
  /** Pattern box size in pixels of the frames given to the tracker. */
  pattern: [number, number];
  /** Search box size in pixels (centred on the predicted position). */
  search: [number, number];
  /** Below this match score the point counts as lost (default 0.6). */
  minScore?: number;
}

export interface TrackStep { x: number; y: number; score: number; lost: boolean }

/** Coarse (half-resolution) search is used when the search radius exceeds this. */
const PYRAMID_RADIUS = 6;
/** Re-anchor to the first frame's pattern when it still matches at least this well. */
const REANCHOR_SCORE = 0.8;

export class PointTracker {
  readonly pw: number;
  readonly ph: number;
  readonly rx: number;
  readonly ry: number;
  private readonly minScore: number;
  private ref: Template;
  private refHalf: Template;
  private prev: Template;
  private prevHalf: Template;
  private x: number;
  private y: number;
  private vx = 0;
  private vy = 0;

  constructor(first: Gray, at: [number, number], opts: TrackerOptions) {
    this.pw = odd(opts.pattern[0]);
    this.ph = odd(opts.pattern[1]);
    this.rx = Math.max(2, Math.round((Math.max(opts.search[0], this.pw) - this.pw) / 2));
    this.ry = Math.max(2, Math.round((Math.max(opts.search[1], this.ph) - this.ph) / 2));
    this.minScore = opts.minScore ?? 0.6;
    [this.x, this.y] = at;
    const half = halfSize(first);
    this.ref = this.prev = makeTemplate(first, this.x, this.y, this.pw, this.ph);
    this.refHalf = this.prevHalf = makeTemplate(half, this.x / 2 - 0.25, this.y / 2 - 0.25, odd(this.pw / 2), odd(this.ph / 2));
  }

  /** True when the starting pattern has too little texture to track. */
  get featureless(): boolean { return this.ref.flat; }

  get position(): [number, number] { return [this.x, this.y]; }

  private locate(g: Gray, half: Gray | null, t: Template, th: Template, px: number, py: number): Match {
    if (half && (this.rx > PYRAMID_RADIUS || this.ry > PYRAMID_RADIUS)) {
      // Half-resolution pixel centres sit at 2i + 0.5 in full-resolution pixels.
      const c = searchAround(half, th, px / 2 - 0.25, py / 2 - 0.25, Math.ceil(this.rx / 2) + 1, Math.ceil(this.ry / 2) + 1, false);
      return preciseMatch(g, t, searchAround(g, t, c.x * 2 + 0.5, c.y * 2 + 0.5, 2, 2, true));
    }
    return preciseMatch(g, t, searchAround(g, t, px, py, this.rx, this.ry, true));
  }

  step(frame: Gray): TrackStep {
    const half = this.rx > PYRAMID_RADIUS || this.ry > PYRAMID_RADIUS ? halfSize(frame) : null;
    let m = this.locate(frame, half, this.prev, this.prevHalf, this.x + this.vx, this.y + this.vy);
    if (m.score < this.minScore && (this.vx !== 0 || this.vy !== 0)) {
      const still = this.locate(frame, half, this.prev, this.prevHalf, this.x, this.y);
      if (still.score > m.score) m = still;
    }
    const anchored = preciseMatch(frame, this.ref, searchAround(frame, this.ref, m.x, m.y, 2, 2, true));
    if (anchored.score >= REANCHOR_SCORE && anchored.score >= m.score - 0.05) m = anchored;
    if (m.score < this.minScore) return { x: this.x, y: this.y, score: Math.max(0, m.score), lost: true };
    // Damped velocity keeps prediction from overshooting on sudden stops.
    this.vx = (m.x - this.x) * 0.7;
    this.vy = (m.y - this.y) * 0.7;
    this.x = m.x;
    this.y = m.y;
    this.prev = makeTemplate(frame, this.x, this.y, this.pw, this.ph);
    if (half) this.prevHalf = makeTemplate(half, this.x / 2 - 0.25, this.y / 2 - 0.25, this.refHalf.w, this.refHalf.h);
    return { x: this.x, y: this.y, score: Math.min(1, m.score), lost: false };
  }
}
