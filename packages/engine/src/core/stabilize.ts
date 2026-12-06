/**
 * Stabilisation from vid.stab global motions: integrate frame-to-frame motion
 * into a camera path, smooth it with a Gaussian, and return per-frame shake
 * (path − smoothed path) for the GPU warp to undo.
 */
export interface GlobalMotion { dx: number; dy: number; angle: number; zoom: number }
export interface Shake { dx: number; dy: number; angle: number; scale: number }

export function stabilizationShake(motions: readonly GlobalMotion[], smoothingFrames: number): Shake[] {
  const n = motions.length;
  const out: Shake[] = new Array(n);
  if (n === 0) return out;
  const px = new Float64Array(n), py = new Float64Array(n), pa = new Float64Array(n);
  let x = 0, y = 0, a = 0;
  for (let i = 0; i < n; i++) {
    const m = motions[i]!;
    // vid.stab reports camera motion: the inverse of how the picture content moved
    // (verified: content panning +4 px/frame gives dx ≈ -4). Integrate content motion.
    if (i > 0) { x -= m.dx; y -= m.dy; a -= m.angle; }
    px[i] = x; py[i] = y; pa[i] = a;
  }
  const r = Math.max(1, Math.round(smoothingFrames));
  const sigma = Math.max(0.5, r / 3);
  const w = new Float64Array(2 * r + 1);
  for (let k = -r; k <= r; k++) w[k + r] = Math.exp(-(k * k) / (2 * sigma * sigma));
  for (let i = 0; i < n; i++) {
    let sx = 0, sy = 0, sa = 0, sw = 0;
    for (let k = -r; k <= r; k++) {
      const j = Math.min(n - 1, Math.max(0, i + k));
      const wk = w[k + r]!;
      sx += px[j]! * wk; sy += py[j]! * wk; sa += pa[j]! * wk; sw += wk;
    }
    out[i] = { dx: px[i]! - sx / sw, dy: py[i]! - sy / sw, angle: pa[i]! - sa / sw, scale: 1 };
  }
  return out;
}
