/**
 * Speaker detection ("who is talking when"), all on this computer.
 *
 * 1. Find speech with an energy detector (frames well above the clip's noise floor).
 * 2. Cut speech into ~1.5 s windows and embed each voice (a WavLM speaker-verification model
 *    in a worker, or the built-in spectral embedding below when the model isn't available).
 * 3. Cluster the embeddings (cosine k-means, number of speakers picked by silhouette unless given).
 * 4. Turn window labels into segments, smoothing out flips shorter than ~0.5 s.
 * 5. Words and captions take the speaker whose segment covers them.
 */
import type { Clip, Color, Flicks, MediaAsset, Sequence } from "@apex/contract";
import { clipSourceTime, secondsToFlicks } from "@apex/contract";

export type SpeakerInfo = NonNullable<MediaAsset["speakers"]>;
export interface Segment { start: number; end: number; speaker: number } // seconds
export interface Region { start: number; end: number } // seconds

/* ------------------------------ speech regions ----------------------------- */

/** Speech regions from frame energy: 20 ms frames above the noise floor, with hangover, merged across short gaps. */
export function speechRegions(x: Float32Array, sr: number, opts: { minSpeech?: number; mergeGap?: number } = {}): Region[] {
  const hop = Math.round(sr * 0.02), n = Math.floor(x.length / hop);
  if (n < 3) return [];
  const db = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let s = 0; for (let i = f * hop; i < (f + 1) * hop; i++) s += x[i]! * x[i]!;
    db[f] = 10 * Math.log10(s / hop + 1e-12);
  }
  const sorted = Float32Array.from(db).sort();
  const floor = sorted[Math.floor(n * 0.1)]!, peak = sorted[Math.floor(n * 0.98)]!;
  // Halfway (in dB) between the noise floor and loud speech, but at least 12 dB above the floor.
  const thr = Math.max(floor + 12, floor + (peak - floor) * 0.45, -55);
  const on = Array.from(db, (v) => v > thr);
  // Hangover: keep 120 ms after speech so word endings stay in.
  for (let f = 0, hang = 0; f < n; f++) { if (on[f]) hang = 6; else if (hang > 0) { on[f] = true; hang--; } }
  const out: Region[] = [];
  let s = -1;
  for (let f = 0; f <= n; f++) {
    if (f < n && on[f]) { if (s < 0) s = f; }
    else if (s >= 0) { out.push({ start: (s * hop) / sr, end: (f * hop) / sr }); s = -1; }
  }
  const merged: Region[] = [];
  for (const r of out) {
    const last = merged[merged.length - 1];
    if (last && r.start - last.end < (opts.mergeGap ?? 0.3)) last.end = r.end; else merged.push({ ...r });
  }
  return merged.filter((r) => r.end - r.start >= (opts.minSpeech ?? 0.25));
}

/** Analysis windows inside speech regions (length `win`, step `hop`; short regions get one window). */
export function speechWindows(regions: Region[], win = 1.5, hop = 0.75): Region[] {
  const out: Region[] = [];
  for (const r of regions) {
    const len = r.end - r.start;
    if (len <= win) { out.push({ ...r }); continue; }
    const n = Math.ceil((len - win) / hop) + 1, step = (len - win) / (n - 1);
    for (let i = 0; i < n; i++) out.push({ start: r.start + i * step, end: r.start + i * step + win });
  }
  return out;
}

/* ------------------------------ spectral embedding ----------------------------- */

function fftMag(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j]!, re[i]!]; [im[i], im[j]] = [im[j]!, im[i]!]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len, wr = Math.cos(a), wi = Math.sin(a);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k]!, ui = im[i + k]!, vr = re[i + k + len / 2]! * cr - im[i + k + len / 2]! * ci, vi = re[i + k + len / 2]! * ci + im[i + k + len / 2]! * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi; re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

const MEL = 26, CEPS = 13;
const hzToMel = (f: number) => 2595 * Math.log10(1 + f / 700);
const melToHz = (m: number) => 700 * (10 ** (m / 2595) - 1);

/**
 * A simple, model-free voice embedding: mean and spread of MFCCs over the window's voiced
 * frames plus the median pitch. Good at telling clearly different voices apart; the WavLM model
 * is used when available.
 */
export function spectralEmbedding(x: Float32Array, sr: number): Float32Array {
  const N = 512, hop = Math.round(sr * 0.01), frames = Math.max(1, Math.floor((x.length - N) / hop));
  const binHz = sr / N, lo = hzToMel(60), hi = hzToMel(Math.min(7600, sr / 2));
  const edges = Array.from({ length: MEL + 2 }, (_, i) => melToHz(lo + ((hi - lo) * i) / (MEL + 1)) / binHz);
  const ceps: number[][] = [], pitches: number[] = [], energies: number[] = [];
  const re = new Float64Array(N), im = new Float64Array(N), mel = new Float64Array(MEL);
  for (let f = 0; f < frames; f++) {
    const o = f * hop;
    let e = 0;
    for (let i = 0; i < N; i++) { const v = (x[o + i] ?? 0) * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (N - 1))); re[i] = v; im[i] = 0; e += v * v; }
    energies.push(e);
    fftMag(re, im);
    for (let m = 0; m < MEL; m++) {
      let s = 0;
      for (let k = Math.floor(edges[m]!); k <= Math.ceil(edges[m + 2]!) && k < N / 2; k++) {
        const w = k < edges[m + 1]! ? (k - edges[m]!) / (edges[m + 1]! - edges[m]!) : (edges[m + 2]! - k) / (edges[m + 2]! - edges[m + 1]!);
        if (w > 0) s += w * (re[k]! * re[k]! + im[k]! * im[k]!);
      }
      mel[m] = Math.log(s + 1e-10);
    }
    const c: number[] = [];
    for (let q = 1; q <= CEPS; q++) { let s = 0; for (let m = 0; m < MEL; m++) s += mel[m]! * Math.cos((Math.PI * q * (m + 0.5)) / MEL); c.push(s); }
    ceps.push(c);
    // Pitch by autocorrelation, 60–400 Hz, on the raw frame.
    let best = 0, lag = 0;
    for (let L = Math.floor(sr / 400); L <= Math.ceil(sr / 60); L++) {
      let s = 0, a = 0, b = 0;
      for (let i = 0; i + L < N; i++) { const u = x[o + i] ?? 0, v = x[o + i + L] ?? 0; s += u * v; a += u * u; b += v * v; }
      const r = s / Math.sqrt(a * b + 1e-12);
      if (r > best) { best = r; lag = L; }
    }
    pitches.push(best > 0.5 && lag ? sr / lag : 0);
  }
  // Keep the louder half of frames (voiced speech).
  const cut = [...energies].sort((a, b) => a - b)[Math.floor(energies.length * 0.5)] ?? 0;
  const keep = ceps.filter((_, i) => energies[i]! >= cut);
  const mean = new Array<number>(CEPS).fill(0), sd = new Array<number>(CEPS).fill(0);
  for (const c of keep) c.forEach((v, i) => { mean[i]! += v / keep.length; });
  for (const c of keep) c.forEach((v, i) => { sd[i]! += (v - mean[i]!) ** 2 / keep.length; });
  const voiced = pitches.filter((p, i) => p > 0 && energies[i]! >= cut).sort((a, b) => a - b);
  const f0 = voiced.length ? voiced[Math.floor(voiced.length / 2)]! : 0;
  const out = new Float32Array(CEPS * 2 + 2);
  mean.forEach((v, i) => { out[i] = v / 10; });
  sd.forEach((v, i) => { out[CEPS + i] = Math.sqrt(v) / 10; });
  // Pitch weighs as much as several coefficients: log-pitch around 150 Hz, scaled.
  out[CEPS * 2] = f0 ? Math.log2(f0 / 150) * 3 : 0;
  out[CEPS * 2 + 1] = f0 ? 1 : 0;
  return out;
}

/* ------------------------------ clustering ----------------------------- */

const norm = (v: Float32Array): Float32Array => { let s = 0; for (const x of v) s += x * x; s = Math.sqrt(s) || 1; return v.map((x) => x / s); };
const dot = (a: Float32Array, b: Float32Array) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!; return s; };

/** Centre embeddings (subtract the mean) so cosine similarity measures differences between voices, then normalise. */
export function prepareEmbeddings(embs: Float32Array[]): Float32Array[] {
  if (!embs.length) return [];
  const d = embs[0]!.length, mean = new Float32Array(d);
  for (const e of embs) for (let i = 0; i < d; i++) mean[i]! += e[i]! / embs.length;
  return embs.map((e) => norm(e.map((v, i) => v - mean[i]!)));
}

function kmeans(x: Float32Array[], k: number, seed: number): { labels: number[]; centroids: Float32Array[] } {
  let s = seed;
  const rand = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  // k-means++ seeding on cosine distance.
  const cents: Float32Array[] = [x[Math.floor(rand() * x.length)]!];
  while (cents.length < k) {
    const d = x.map((p) => Math.min(...cents.map((c) => 1 - dot(p, c))) ** 2);
    const tot = d.reduce((a, b) => a + b, 0);
    let r = rand() * tot, i = 0;
    for (; i < d.length - 1 && r > d[i]!; i++) r -= d[i]!;
    cents.push(x[i]!);
  }
  let labels = new Array<number>(x.length).fill(0);
  for (let it = 0; it < 50; it++) {
    const next = x.map((p) => { let b = 0, bs = -Infinity; cents.forEach((c, j) => { const v = dot(p, c); if (v > bs) { bs = v; b = j; } }); return b; });
    const same = next.every((l, i) => l === labels[i]);
    labels = next;
    for (let j = 0; j < k; j++) {
      const m = new Float32Array(x[0]!.length); let n = 0;
      x.forEach((p, i) => { if (labels[i] === j) { n++; for (let q = 0; q < m.length; q++) m[q]! += p[q]!; } });
      cents[j] = n ? norm(m) : cents[j]!;
    }
    if (same && it > 0) break;
  }
  return { labels, centroids: cents };
}

function silhouette(x: Float32Array[], labels: number[], k: number): number {
  let total = 0;
  for (let i = 0; i < x.length; i++) {
    const sums = new Array<number>(k).fill(0), counts = new Array<number>(k).fill(0);
    for (let j = 0; j < x.length; j++) if (j !== i) { sums[labels[j]!]! += 1 - dot(x[i]!, x[j]!); counts[labels[j]!]!++; }
    const own = labels[i]!;
    if (counts[own]! === 0) continue;
    const a = sums[own]! / counts[own]!;
    let b = Infinity;
    for (let c = 0; c < k; c++) if (c !== own && counts[c]! > 0) b = Math.min(b, sums[c]! / counts[c]!);
    if (Number.isFinite(b)) total += (b - a) / Math.max(a, b);
  }
  return total / x.length;
}

/** Raw-space cosine similarity above which two clusters are the same voice, per embedding type. */
export const SAME_SPEAKER = { spectral: 0.94, wavlm: 0.86 } as const;

/**
 * Cluster voice embeddings. With `speakers` given, uses exactly that many. Otherwise tries 2–6 on
 * centred embeddings and keeps the best silhouette, then merges clusters whose average raw
 * embeddings are more alike than `sameSpeaker` (one voice saying different things can look like
 * two clusters after centring). Speakers are numbered in order of first appearance.
 */
export function clusterSpeakers(raw: Float32Array[], opts: { speakers?: number; sameSpeaker?: number; scores?: Record<number, number> } = {}): number[] {
  const x = prepareEmbeddings(raw);
  const { speakers } = opts;
  if (x.length < 2 || speakers === 1) return x.map(() => 0);
  const fit = (k: number) => {
    let best = { labels: [] as number[], score: -Infinity };
    for (const seed of [7, 1234, 99991]) {
      const r = kmeans(x, k, seed);
      const used = new Set(r.labels).size;
      const score = used < k ? -1 : silhouette(x, r.labels, k);
      if (score > best.score) best = { labels: r.labels, score };
    }
    return best;
  };
  let labels: number[];
  if (speakers) labels = fit(Math.min(speakers, x.length)).labels;
  else {
    let chosen = { labels: x.map(() => 0), score: 0.12 }; // a split must beat this to count
    for (let k = 2; k <= Math.min(6, x.length - 1); k++) {
      const r = fit(k);
      if (opts.scores) opts.scores[k] = r.score;
      if (r.score > chosen.score + (k > 2 ? 0.02 : 0)) chosen = r;
    }
    labels = chosen.labels;
    // Merge clusters that are the same voice in the raw embedding space.
    const same = opts.sameSpeaker ?? SAME_SPEAKER.spectral;
    const unit = raw.map((r) => norm(r));
    for (;;) {
      const ks = [...new Set(labels)];
      if (ks.length < 2) break;
      const cent = new Map(ks.map((k) => { const m = new Float32Array(unit[0]!.length); unit.forEach((u, i) => { if (labels[i] === k) for (let q = 0; q < m.length; q++) m[q]! += u[q]!; }); return [k, norm(m)] as const; }));
      let best: [number, number, number] | null = null;
      for (let i = 0; i < ks.length; i++) for (let j = i + 1; j < ks.length; j++) {
        const sim = dot(cent.get(ks[i]!)!, cent.get(ks[j]!)!);
        if (sim > same && (!best || sim > best[2])) best = [ks[i]!, ks[j]!, sim];
      }
      if (!best) break;
      const [keep, drop] = best;
      labels = labels.map((l) => (l === drop ? keep : l));
    }
  }
  const order = new Map<number, number>();
  return labels.map((l) => { if (!order.has(l)) order.set(l, order.size); return order.get(l)!; });
}

/* ------------------------------ segments ----------------------------- */

/**
 * Window labels → segments over the speech regions. Each 50 ms step takes the speaker of the
 * windows covering it (closest window centre wins ties); runs shorter than `minRun` are absorbed by
 * their neighbours.
 */
export function labelsToSegments(windows: Region[], labels: number[], regions: Region[], minRun = 0.5): Segment[] {
  const out: Segment[] = [];
  const STEP = 0.05;
  for (const r of regions) {
    const steps: number[] = [];
    for (let t = r.start; t < r.end; t += STEP) {
      const mid = t + STEP / 2;
      const votes = new Map<number, number>();
      windows.forEach((w, i) => { if (mid >= w.start && mid < w.end) { const c = (w.start + w.end) / 2; votes.set(labels[i]!, (votes.get(labels[i]!) ?? 0) + 1 / (1 + Math.abs(mid - c))); } });
      if (!votes.size) {
        // No window here: nearest window.
        let bi = 0, bd = Infinity;
        windows.forEach((w, i) => { const d = Math.min(Math.abs(mid - w.start), Math.abs(mid - w.end)); if (d < bd) { bd = d; bi = i; } });
        steps.push(labels[bi] ?? 0);
      } else steps.push([...votes].sort((a, b) => b[1] - a[1])[0]![0]);
    }
    // Absorb short runs.
    const minSteps = Math.round(minRun / STEP);
    for (let pass = 0; pass < 3; pass++) {
      let i = 0;
      while (i < steps.length) {
        let j = i; while (j < steps.length && steps[j] === steps[i]) j++;
        if (j - i < minSteps && (i > 0 || j < steps.length)) {
          const fill = i > 0 ? steps[i - 1]! : steps[j]!;
          for (let q = i; q < j; q++) steps[q] = fill;
        }
        i = j;
      }
    }
    let i = 0;
    while (i < steps.length) {
      let j = i; while (j < steps.length && steps[j] === steps[i]) j++;
      out.push({ start: r.start + i * STEP, end: Math.min(r.end, r.start + j * STEP), speaker: steps[i]! });
      i = j;
    }
  }
  // Join neighbours of the same speaker across short silences.
  const merged: Segment[] = [];
  for (const s of out) {
    const last = merged[merged.length - 1];
    if (last && last.speaker === s.speaker && s.start - last.end < 0.6) last.end = s.end; else merged.push({ ...s });
  }
  return merged;
}

/** The speaker talking at `t` (seconds): the covering segment, else the nearest within `slack`. */
export function speakerAt(segs: Segment[], t: number, slack = 0.4): number | undefined {
  let best: Segment | undefined, bd = slack;
  for (const s of segs) {
    if (t >= s.start && t < s.end) return s.speaker;
    const d = Math.min(Math.abs(t - s.start), Math.abs(t - s.end));
    if (d < bd) { bd = d; best = s; }
  }
  return best?.speaker;
}

/** The speaker who talks most between a and b (seconds), if anyone does. */
export function majoritySpeaker(segs: Segment[], a: number, b: number): number | undefined {
  const tally = new Map<number, number>();
  for (const s of segs) { const o = Math.min(b, s.end) - Math.max(a, s.start); if (o > 0) tally.set(s.speaker, (tally.get(s.speaker) ?? 0) + o); }
  if (!tally.size) return speakerAt(segs, (a + b) / 2);
  return [...tally].sort((x, y) => y[1] - x[1])[0]![0];
}

/* ------------------------------ sequence mapping ----------------------------- */

type MediaClipT = Clip & { type: "media" };
const F = 705_600_000;

/** Audio clips (enabled, on unmuted tracks) that overlap [start, end) of the sequence. */
export function audioClipsIn(seq: Sequence, start: Flicks, end: Flicks): MediaClipT[] {
  return seq.audioTracks.filter((t) => !t.muted).flatMap((t) => t.clips)
    .filter((c): c is MediaClipT => c.type === "media" && c.enabled && c.start < end && c.start + c.duration > start);
}

/** Source ranges (flicks) each asset plays within [start, end) of the sequence, merged per asset. */
export function sourceSpans(seq: Sequence, start: Flicks, end: Flicks): Map<string, [Flicks, Flicks]> {
  const spans = new Map<string, [Flicks, Flicks]>();
  for (const c of audioClipsIn(seq, start, end)) {
    const a = Math.max(start, c.start), b = Math.min(end, c.start + c.duration);
    const s0 = clipSourceTime(c, a), s1 = clipSourceTime(c, b);
    const lo = Math.max(0, Math.min(s0, s1)), hi = Math.max(s0, s1);
    const cur = spans.get(c.mediaId);
    spans.set(c.mediaId, cur ? [Math.min(cur[0], lo), Math.max(cur[1], hi)] : [lo, hi]);
  }
  return spans;
}

/** Segments (in sequence seconds, relative to `origin`) for everything audible in [origin, end). */
export function sequenceSegments(seq: Sequence, media: MediaAsset[], origin: Flicks, end: Flicks): Segment[] {
  const out: Segment[] = [];
  for (const c of audioClipsIn(seq, origin, end)) {
    const sp = media.find((m) => m.id === c.mediaId)?.speakers;
    if (!sp) continue;
    const a = Math.max(origin, c.start), b = Math.min(end, c.start + c.duration);
    const speed = c.speed || 1;
    for (const s of sp.segments) {
      // Source → timeline (constant speed; ramps map closely enough for colouring).
      const t0 = c.start + (s.start - c.sourceIn) / speed, t1 = c.start + (s.end - c.sourceIn) / speed;
      const lo = Math.max(a, Math.min(t0, t1)), hi = Math.min(b, Math.max(t0, t1));
      if (hi > lo) out.push({ start: (lo - origin) / F, end: (hi - origin) / F, speaker: s.speaker });
    }
  }
  return out.sort((x, y) => x.start - y.start);
}

/** Store segments (asset-local seconds) on an asset in its source time. */
export function toSpeakerInfo(segs: Segment[], offset: Flicks, names: string[], prev?: SpeakerInfo): SpeakerInfo {
  return {
    names,
    ...(prev?.colors ? { colors: prev.colors } : {}),
    segments: segs.map((s) => ({ start: offset + secondsToFlicks(s.start), end: offset + secondsToFlicks(s.end), speaker: s.speaker })),
  };
}

export const defaultSpeakerName = (i: number) => `Speaker ${i + 1}`;

/** Caption colour of a speaker: the per-speaker override, else the palette. */
export function speakerColor(i: number, palette: Color[], info?: SpeakerInfo): Color {
  return info?.colors?.[i] ?? palette[i % palette.length]!;
}
