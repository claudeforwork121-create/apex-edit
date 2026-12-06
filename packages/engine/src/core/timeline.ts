import { clipSourceTime } from "@apex/contract";
/**
 * Timeline queries: which clips are visible/audible at a time, transitions,
 * timeline → source time mapping. Pure functions over the immutable project.
 */
import type { Clip, Flicks, MediaClip, Sequence, Track, TransitionInstance } from "@apex/contract";

export function clipEnd(c: Clip): Flicks {
  return c.start + c.duration;
}

/** Last end time of any clip on any track. */
export function sequenceDuration(seq: Sequence): Flicks {
  let end = 0;
  for (const tr of seq.videoTracks) for (const c of tr.clips) end = Math.max(end, clipEnd(c));
  for (const tr of seq.audioTracks) for (const c of tr.clips) end = Math.max(end, clipEnd(c));
  return end;
}

/** Index of the clip covering t (start <= t < end), or -1. Clips are sorted by start. */
export function clipIndexAt(clips: readonly Clip[], t: Flicks): number {
  let lo = 0, hi = clips.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const c = clips[mid]!;
    if (t < c.start) hi = mid - 1;
    else if (t >= clipEnd(c)) lo = mid + 1;
    else return mid;
  }
  return -1;
}

/** Index of the first clip whose end is after t (the covering clip or the next one), or clips.length. */
export function firstClipEndingAfter(clips: readonly Clip[], t: Flicks): number {
  let lo = 0, hi = clips.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (clipEnd(clips[mid]!) <= t) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/**
 * Source (media) time shown by a media clip at timeline time t. Extrapolates
 * past the clip edges (transition handles); callers clamp to the media.
 */
export function sourceTimeAt(clip: MediaClip, t: Flicks): Flicks {
  return clipSourceTime(clip, t); // handles speed ramps
}

/** Window of a clip's incoming transition, relative to the cut at clip.start. */
export function transitionWindow(clip: Clip, tr: TransitionInstance = clip.transitionIn!): { start: Flicks; end: Flicks } {
  const d = Math.max(0, tr.duration);
  const cut = clip.start;
  switch (tr.alignment) {
    case "start": return { start: cut, end: cut + d };
    case "end": return { start: cut - d, end: cut };
    default: return { start: cut - Math.floor(d / 2), end: cut - Math.floor(d / 2) + d };
  }
}

export interface ClipRef {
  clip: Clip;
  /** Time relative to the clip start (keyframe time base). May be < 0 or >= duration inside transitions. */
  local: Flicks;
}

export type TrackItem =
  | { kind: "clip"; track: Track; trackIndex: number; ref: ClipRef }
  | {
      kind: "transition";
      track: Track;
      trackIndex: number;
      transition: TransitionInstance;
      /** Outgoing clip (null when the transition starts from nothing). */
      from: ClipRef | null;
      to: ClipRef;
      progress: number;
    };

const visibleTracks = (tracks: readonly Track[]): { track: Track; index: number }[] => {
  const anySolo = tracks.some((t) => t.solo && !t.muted);
  const out: { track: Track; index: number }[] = [];
  tracks.forEach((track, index) => {
    if (track.muted) return;
    if (anySolo && !track.solo) return;
    out.push({ track, index });
  });
  return out;
};

/** What a single track contributes at time t. */
export function trackItemAt(track: Track, trackIndex: number, t: Flicks): TrackItem | null {
  const clips = track.clips;
  if (clips.length === 0) return null;
  const i = firstClipEndingAfter(clips, t);
  // A transition owned by clip k can cover times before k.start (center/end alignment),
  // so check the covering clip and the next one.
  for (const k of [i, i + 1]) {
    const c = clips[k];
    if (!c || !c.enabled || !c.transitionIn || c.transitionIn.duration <= 0) continue;
    const w = transitionWindow(c);
    if (t < w.start || t >= w.end) continue;
    const prev = clips[k - 1];
    const adjacent = prev && prev.enabled && clipEnd(prev) === c.start;
    return {
      kind: "transition",
      track,
      trackIndex,
      transition: c.transitionIn,
      from: adjacent ? { clip: prev, local: t - prev.start } : null,
      to: { clip: c, local: t - c.start },
      progress: Math.min(1, Math.max(0, (t - w.start) / Math.max(1, w.end - w.start))),
    };
  }
  const c = clips[i];
  if (!c || !c.enabled || t < c.start || t >= clipEnd(c)) return null;
  return { kind: "clip", track, trackIndex, ref: { clip: c, local: t - c.start } };
}

/** Visible video items bottom (V1) → top. */
export function videoItemsAt(seq: Sequence, t: Flicks): TrackItem[] {
  const out: TrackItem[] = [];
  for (const { track, index } of visibleTracks(seq.videoTracks)) {
    const item = trackItemAt(track, index, t);
    if (item) out.push(item);
  }
  return out;
}

/** Audio clips overlapping [t0, t1) on audible tracks (solo honoured). */
export function audioClipsInRange(seq: Sequence, t0: Flicks, t1: Flicks): { track: Track; trackIndex: number; clip: Clip }[] {
  const out: { track: Track; trackIndex: number; clip: Clip }[] = [];
  for (const { track, index } of visibleTracks(seq.audioTracks)) {
    for (let i = firstClipEndingAfter(track.clips, t0 - maxTransitionReach(track)); i < track.clips.length; i++) {
      const c = track.clips[i]!;
      if (c.start >= t1 + maxTransitionReach(track)) break;
      if (c.enabled) out.push({ track, trackIndex: index, clip: c });
    }
  }
  return out;
}

const maxTransitionReach = (track: Track): Flicks => {
  let m = 0;
  for (const c of track.clips) if (c.transitionIn) m = Math.max(m, c.transitionIn.duration);
  return m;
};

/** Every media id referenced by a sequence (for preloading). */
export function mediaIdsInRange(seq: Sequence, t0: Flicks, t1: Flicks): Set<string> {
  const ids = new Set<string>();
  for (const tr of [...seq.videoTracks, ...seq.audioTracks]) {
    for (const c of tr.clips) {
      if (c.type !== "media") continue;
      if (clipEnd(c) < t0 || c.start > t1) continue;
      ids.add(c.mediaId);
    }
  }
  return ids;
}
