/**
 * Line up recordings of the same moment (multicam angles) by their sound: compare
 * onset envelopes (where the sound suddenly gets louder: claps, words, footsteps),
 * coarse search over ±maxLag, then refine.
 */

/** Onset strength at `rate` frames per second from mono samples. */
export function onsetEnvelope(samples: Float32Array, sampleRate: number, rate = 100): Float32Array {
  const hop = Math.max(1, Math.round(sampleRate / rate));
  const n = Math.floor(samples.length / hop);
  const env = new Float32Array(n);
  let prev = 0;
  for (let i = 0; i < n; i++) {
    let e = 0;
    for (let k = i * hop; k < (i + 1) * hop; k++) e += samples[k]! * samples[k]!;
    const l = Math.log(1e-6 + Math.sqrt(e / hop));
    env[i] = Math.max(0, l - prev); // rises only
    prev = l;
  }
  // Remove the mean and normalise, so loud and quiet recorders compare fairly.
  let mean = 0; for (const v of env) mean += v; mean /= Math.max(1, n);
  let sd = 0; for (let i = 0; i < n; i++) { env[i] = env[i]! - mean; sd += env[i]! * env[i]!; }
  sd = Math.sqrt(sd / Math.max(1, n)) || 1;
  for (let i = 0; i < n; i++) env[i] = env[i]! / sd;
  return env;
}

function corr(a: Float32Array, b: Float32Array, lag: number): number {
  // Score for b shifted by `lag` frames: sum a[i] * b[i - lag], normalised by overlap.
  let s = 0, n = 0;
  const lo = Math.max(0, lag), hi = Math.min(a.length, b.length + lag);
  for (let i = lo; i < hi; i++) { s += a[i]! * b[i - lag]!; n++; }
  // Normalise by at least half the shorter recording: a tiny overlap can't win by luck.
  const minN = Math.min(a.length, b.length) / 2;
  return n > 20 ? s / Math.max(n, minN) : -Infinity;
}

/**
 * How many seconds later the shared sound happens in `ref` than in `other`
 * (so placing `other` that much later lines them up), and a confidence score.
 */
export function syncOffset(ref: Float32Array, other: Float32Array, rate = 100, maxLagSec = 60): { offset: number; score: number } {
  const max = Math.round(maxLagSec * rate);
  // Coarse: max-pool by 4 (keeps one-frame onsets), search every pooled frame.
  const D = 4;
  const pool = (e: Float32Array) => { const o = new Float32Array(Math.ceil(e.length / D)); for (let i = 0; i < o.length; i++) { let m = -Infinity; for (let k = i * D; k < Math.min(e.length, (i + 1) * D); k++) m = Math.max(m, e[k]!); o[i] = m; } return o; };
  const pa = pool(ref), pb = pool(other);
  let bestC = 0, bestCS = -Infinity;
  for (let lag = -Math.ceil(max / D); lag <= Math.ceil(max / D); lag++) { const sc = corr(pa, pb, lag); if (sc > bestCS) { bestCS = sc; bestC = lag; } }
  // Fine: full resolution around the coarse answer.
  let best = bestC * D, bestS = -Infinity;
  for (let lag = bestC * D - 2 * D; lag <= bestC * D + 2 * D; lag++) { const sc = corr(ref, other, lag); if (sc > bestS) { bestS = sc; best = lag; } }
  return { offset: best / rate, score: Number.isFinite(bestS) ? bestS : 0 };
}
