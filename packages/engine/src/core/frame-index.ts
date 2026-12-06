/**
 * Sample tables and the seek math built on them. All times are integers in the
 * track timescale; presentation times already have the edit list applied and
 * are rebased so the first presented frame is at 0.
 */
export interface SampleTable {
  timescale: number;
  /** Decode order. */
  pts: Float64Array;
  duration: Float64Array;
  isSync: Uint8Array;
  offset: Float64Array;
  size: Uint32Array;
  /** Sample indices sorted by pts (presentation order). */
  byPts: Uint32Array;
  /** Decode indices of sync samples, ascending. */
  syncs: Uint32Array;
}

export interface RawSample {
  cts: number;
  dts: number;
  duration: number;
  isSync: boolean;
  offset: number;
  size: number;
}

/**
 * Build a table from mp4box-style samples; `ptsOffset` (timescale units) is
 * subtracted from cts. With `editList` the offset comes from the track's edit
 * list and samples presented before it (trimmed heads, decoder priming) are
 * decodable but never shown; otherwise times are rebased to the first frame.
 */
export function buildSampleTable(samples: readonly RawSample[], timescale: number, ptsOffset: number, opts: { editList?: boolean } = {}): SampleTable {
  const n = samples.length;
  const pts = new Float64Array(n), duration = new Float64Array(n), offset = new Float64Array(n);
  const size = new Uint32Array(n), isSync = new Uint8Array(n);
  let minPts = Infinity;
  for (let i = 0; i < n; i++) {
    const s = samples[i]!;
    pts[i] = s.cts - ptsOffset;
    duration[i] = s.duration;
    offset[i] = s.offset;
    size[i] = s.size;
    isSync[i] = s.isSync ? 1 : 0;
    if (pts[i]! < minPts) minPts = pts[i]!;
  }
  // Rebase so the earliest presented frame is t = 0 (ffmpeg's start_time convention).
  if (!opts.editList && n > 0 && minPts !== 0) for (let i = 0; i < n; i++) pts[i] = pts[i]! - minPts;
  const shown: number[] = [];
  for (let i = 0; i < n; i++) if (pts[i]! > -0.5) shown.push(i);
  const byPts = Uint32Array.from(shown.length ? shown : Array.from({ length: n }, (_, i) => i));
  byPts.sort((a, b) => pts[a]! - pts[b]! || a - b);
  // Presentation durations from consecutive pts (stts durations are decode-order).
  for (let k = 0; k + 1 < byPts.length; k++) {
    const d = pts[byPts[k + 1]!]! - pts[byPts[k]!]!;
    if (d > 0) duration[byPts[k]!] = d;
  }
  const syncList: number[] = [];
  for (let i = 0; i < n; i++) if (isSync[i]) syncList.push(i);
  if (syncList.length === 0 && n > 0) { syncList.push(0); isSync[0] = 1; }
  return { timescale, pts, duration, isSync, offset, size, byPts, syncs: Uint32Array.from(syncList) };
}

/** Presentation-order position k of the frame covering time t (clamped to the clip). */
export function presentationIndexAt(table: SampleTable, t: number): number {
  const { byPts, pts } = table;
  const n = byPts.length;
  if (n === 0) return -1;
  // Tolerance: half a timescale tick, so exact frame starts never round down a frame.
  const target = t + 0.5;
  let lo = 0, hi = n - 1;
  if (target < pts[byPts[0]!]!) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (pts[byPts[mid]!]! <= target) lo = mid; else hi = mid - 1;
  }
  return lo;
}

/** Decode index of the frame shown at time t. */
export function sampleAt(table: SampleTable, t: number): number {
  const k = presentationIndexAt(table, t);
  return k < 0 ? -1 : table.byPts[k]!;
}

/** Nearest sync sample at or before decode index i. */
export function syncAtOrBefore(table: SampleTable, i: number): number {
  const s = table.syncs;
  let lo = 0, hi = s.length - 1, best = s[0] ?? 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (s[mid]! <= i) { best = s[mid]!; lo = mid + 1; } else hi = mid - 1;
  }
  return best;
}

/** Next sync sample strictly after decode index i, or table length. */
export function syncAfter(table: SampleTable, i: number): number {
  const s = table.syncs;
  let lo = 0, hi = s.length - 1, best = table.pts.length;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (s[mid]! > i) { best = s[mid]!; hi = mid - 1; } else lo = mid + 1;
  }
  return best;
}

/**
 * Decode range for an exact seek to time t: from the previous sync sample up to
 * the last sample (in decode order) whose pts is <= the target frame's pts —
 * every frame the decoder must see before it can output the target.
 */
export function seekPlan(table: SampleTable, t: number): { target: number; from: number; to: number } {
  const target = sampleAt(table, t);
  if (target < 0) return { target: -1, from: 0, to: -1 };
  const from = syncAtOrBefore(table, target);
  // B-frame streams: the target may be decoded after later-pts frames; we only
  // need up to the target itself in decode order (references precede it).
  return { target, from, to: target };
}

/**
 * Whether continuing to decode forward from `cursor` (next decode index) reaches
 * time t sooner than seeking: true if no sync sample lies between them, or the
 * distance is small.
 */
export function shouldContinue(table: SampleTable, cursor: number, t: number, maxFramesAhead: number): boolean {
  const target = sampleAt(table, t);
  if (target < 0 || cursor < 0) return false;
  if (target < cursor) return false; // already passed in decode order: frame must be in the queue or we seek
  if (target - cursor <= maxFramesAhead) return true;
  return syncAtOrBefore(table, target) <= cursor;
}

/** Microsecond timestamp used for WebCodecs chunks of sample i. */
export const sampleTimestampUs = (table: SampleTable, i: number): number => Math.round((table.pts[i]! * 1e6) / table.timescale);
export const sampleDurationUs = (table: SampleTable, i: number): number => Math.max(1, Math.round((table.duration[i]! * 1e6) / table.timescale));

/** Average frame duration in timescale units. */
export function averageFrameDuration(table: SampleTable): number {
  const n = table.byPts.length;
  if (n < 2) return table.duration[0] ?? table.timescale / 30;
  return (table.pts[table.byPts[n - 1]!]! - table.pts[table.byPts[0]!]!) / (n - 1);
}
