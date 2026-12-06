/**
 * Pure timeline editing operations. All functions mutate an immer DRAFT
 * (call them inside `produce`) so the store gets structural sharing for free.
 */
import type { Clip, Sequence, Track, Flicks, MediaAsset, Animatable, ParamValue, Keyframe, Interpolation } from "@apex/contract";
import { evaluate, rampSourceOffset } from "@apex/contract";
import { current, isDraft } from "immer";
import { newId } from "./factory";

export interface ClipRef {
  track: Track;
  trackIndex: number;
  kind: "video" | "audio";
  clip: Clip;
  index: number;
}

export const clipEnd = (c: Clip): Flicks => c.start + c.duration;

export function allTracks(seq: Sequence): Track[] {
  return [...seq.videoTracks, ...seq.audioTracks];
}

export function findClip(seq: Sequence, clipId: string): ClipRef | null {
  for (const kind of ["video", "audio"] as const) {
    const tracks = kind === "video" ? seq.videoTracks : seq.audioTracks;
    for (let ti = 0; ti < tracks.length; ti++) {
      const track = tracks[ti]!;
      const index = track.clips.findIndex((c) => c.id === clipId);
      if (index >= 0) return { track, trackIndex: ti, kind, clip: track.clips[index]!, index };
    }
  }
  return null;
}

export function findTrack(seq: Sequence, trackId: string): { track: Track; kind: "video" | "audio"; index: number } | null {
  let i = seq.videoTracks.findIndex((t) => t.id === trackId);
  if (i >= 0) return { track: seq.videoTracks[i]!, kind: "video", index: i };
  i = seq.audioTracks.findIndex((t) => t.id === trackId);
  if (i >= 0) return { track: seq.audioTracks[i]!, kind: "audio", index: i };
  return null;
}

export function sequenceDuration(seq: Sequence): Flicks {
  let end = 0;
  for (const t of allTracks(seq)) for (const c of t.clips) end = Math.max(end, clipEnd(c));
  return end;
}

export const sortClips = (track: Track) => track.clips.sort((a, b) => a.start - b.start);

/** Ids of clips linked to any of `ids` (including themselves). */
export function expandLinked(seq: Sequence, ids: Iterable<string>): Set<string> {
  const out = new Set(ids);
  const groups = new Set<string>();
  for (const id of out) {
    const ref = findClip(seq, id);
    if (ref?.clip.linkGroup) groups.add(ref.clip.linkGroup);
  }
  if (groups.size) for (const t of allTracks(seq)) for (const c of t.clips) if (c.linkGroup && groups.has(c.linkGroup)) out.add(c.id);
  return out;
}

/** Shift the source offset of a clip when its left edge moves by `delta` timeline flicks. */
function shiftSourceIn(c: Clip, delta: Flicks) {
  if (c.type === "media") c.sourceIn += c.speedRamp ? rampSourceOffset(c.speedRamp, delta) : Math.round(delta * c.speed);
  else if (c.type === "scene3d") c.sceneIn += delta;
  else if (c.type === "sequence") c.sourceIn += delta;
}

/** Split a clip (draft) at absolute time t. Returns the new right-hand clip, or null if t is outside. */
export function splitClipAt(track: Track, clip: Clip, t: Flicks, linkMap?: Map<string, string>): Clip | null {
  if (t <= clip.start || t >= clipEnd(clip)) return null;
  const right = structuredClone(isDraft(clip) ? current(clip) : clip) as Clip;
  right.id = newId();
  if (clip.linkGroup) {
    // Right halves of a linked pair stay linked to each other, not to the left halves.
    if (linkMap) {
      if (!linkMap.has(clip.linkGroup)) linkMap.set(clip.linkGroup, newId());
      right.linkGroup = linkMap.get(clip.linkGroup);
    } else delete right.linkGroup;
  }
  const leftDur = t - clip.start;
  right.start = t;
  right.duration = clip.duration - leftDur;
  shiftSourceIn(right, leftDur);
  shiftKeyframes(right, -leftDur);
  delete right.transitionIn;
  clip.duration = leftDur;
  track.clips.push(right);
  sortClips(track);
  return right;
}

/** Remove the range [start, end) from a track (overwrite edit). Clips in `except` are untouched. */
export function carve(track: Track, start: Flicks, end: Flicks, except: Set<string> = new Set()) {
  if (end <= start) return;
  for (const c of [...track.clips]) {
    if (except.has(c.id)) continue;
    const cs = c.start, ce = clipEnd(c);
    if (ce <= start || cs >= end) continue;
    if (cs >= start && ce <= end) {
      track.clips.splice(track.clips.indexOf(c), 1);
    } else if (cs < start && ce > end) {
      const right = splitClipAt(track, c, end);
      c.duration = start - cs;
      void right;
    } else if (cs < start) {
      c.duration = start - cs;
    } else {
      const cut = end - cs;
      c.start = end;
      c.duration -= cut;
      shiftSourceIn(c, cut);
      shiftKeyframes(c, -cut);
      delete c.transitionIn;
    }
  }
  sortClips(track);
}

/** Shift every clip starting at or after `at` by `delta` (ripple). */
export function rippleTrack(track: Track, at: Flicks, delta: Flicks, except: Set<string> = new Set()) {
  for (const c of track.clips) if (!except.has(c.id) && c.start >= at) c.start = Math.max(0, c.start + delta);
  sortClips(track);
}

/** Place a clip on a track. "overwrite" replaces what's underneath; "insert" pushes later clips right. */
export function placeClip(track: Track, clip: Clip, mode: "overwrite" | "insert" = "overwrite") {
  if (mode === "insert") {
    const straddler = track.clips.find((c) => c.start < clip.start && clipEnd(c) > clip.start);
    if (straddler) splitClipAt(track, straddler, clip.start);
    rippleTrack(track, clip.start, clip.duration);
  } else {
    carve(track, clip.start, clipEnd(clip));
  }
  track.clips.push(clip);
  sortClips(track);
}

/**
 * Move clips by a time delta and (optionally) a track delta within the same kind.
 * Overwrite semantics at the destination. Linked clips should already be in `ids`.
 */
export function moveClips(seq: Sequence, ids: Set<string>, delta: Flicks, trackDelta: { video: number; audio: number } = { video: 0, audio: 0 }) {
  const moving: { clip: Clip; kind: "video" | "audio"; to: number }[] = [];
  // Clamp so nothing moves before 0.
  let minStart = Infinity;
  for (const id of ids) { const r = findClip(seq, id); if (r) minStart = Math.min(minStart, r.clip.start); }
  if (minStart === Infinity) return;
  const d = Math.max(delta, -minStart);

  for (const id of ids) {
    const r = findClip(seq, id);
    if (!r || r.track.locked) continue;
    const tracks = r.kind === "video" ? seq.videoTracks : seq.audioTracks;
    const to = Math.min(tracks.length - 1, Math.max(0, r.trackIndex + trackDelta[r.kind]));
    r.track.clips.splice(r.index, 1);
    moving.push({ clip: r.clip, kind: r.kind, to });
  }
  for (const m of moving) {
    m.clip.start += d;
    const tracks = m.kind === "video" ? seq.videoTracks : seq.audioTracks;
    const dest = tracks[m.to]!;
    carve(dest, m.clip.start, clipEnd(m.clip), ids);
    dest.clips.push(m.clip);
    sortClips(dest);
  }
}

/** Max source extent for a media clip (in timeline flicks from sourceIn). */
function sourceLimits(clip: Clip, media: MediaAsset | undefined): { maxLeftExtend: Flicks; maxDuration: Flicks } {
  if (clip.type === "media" && media && media.duration > 0) {
    const speed = Math.abs(clip.speed) || 1;
    return { maxLeftExtend: Math.floor(clip.sourceIn / speed), maxDuration: Math.floor((media.duration - clip.sourceIn) / speed) };
  }
  if (clip.type === "scene3d") return { maxLeftExtend: clip.sceneIn, maxDuration: Infinity };
  if (clip.type === "sequence") return { maxLeftExtend: clip.sourceIn, maxDuration: Infinity };
  return { maxLeftExtend: Infinity, maxDuration: Infinity }; // stills, text, solids: unlimited
}

export type TrimMode = "normal" | "ripple";

/**
 * Trim the start or end edge of a clip by `delta`. Respects source media length,
 * neighbouring clips (normal mode), and a 1-frame minimum.
 */
export function trimClip(seq: Sequence, clipId: string, edge: "start" | "end", delta: Flicks, minDur: Flicks, media: MediaAsset | undefined, mode: TrimMode = "normal") {
  const r = findClip(seq, clipId);
  if (!r || r.track.locked) return;
  const c = r.clip;
  const lim = sourceLimits(c, media);
  const prev = r.track.clips[r.index - 1];
  const next = r.track.clips[r.index + 1];
  if (edge === "start") {
    let d = delta;
    d = Math.max(d, -lim.maxLeftExtend); // can't extend before source start
    if (mode === "normal") d = Math.max(d, (prev ? clipEnd(prev) : 0) - c.start);
    else d = Math.max(d, -c.start);
    d = Math.min(d, c.duration - minDur);
    if (mode === "ripple") {
      // Keep the clip's left edge fixed; content shifts; everything after moves.
      shiftSourceIn(c, d);
      shiftKeyframes(c, -d);
      c.duration -= d;
      rippleTrack(r.track, clipEnd(c) + d, -d, new Set([c.id]));
    } else {
      c.start += d;
      c.duration -= d;
      shiftSourceIn(c, d);
      shiftKeyframes(c, -d);
    }
  } else {
    let d = delta;
    d = Math.min(d, lim.maxDuration - c.duration);
    if (mode === "normal" && next) d = Math.min(d, next.start - clipEnd(c));
    d = Math.max(d, minDur - c.duration);
    const oldEnd = clipEnd(c);
    c.duration += d;
    if (mode === "ripple") rippleTrack(r.track, oldEnd, d, new Set([c.id]));
  }
}

/** Shift all keyframes of a clip by `delta` (used when its in-point changes). */
export function shiftKeyframes(c: Clip, delta: Flicks) {
  if (delta === 0) return;
  const visit = (a: unknown) => {
    if (a && typeof a === "object") {
      const anim = a as Partial<Animatable>;
      if (Array.isArray(anim.keyframes) && "value" in anim) {
        for (const k of anim.keyframes) k.t += delta;
        return;
      }
      for (const v of Object.values(a as Record<string, unknown>)) visit(v);
    }
  };
  if ("transform" in c && c.transform) visit(c.transform);
  for (const e of c.effects) visit(e.params);
  if (c.type === "text") { visit(c.font); visit(c.fill); if (c.stroke) visit(c.stroke); }
  if (c.type === "solid") visit(c.fill);
  if (c.type === "media" && c.audio) visit(c.audio);
  if (c.type === "media" && c.speedRamp) visit(c.speedRamp);
}

/** Split every unlocked clip under the playhead (or only `ids` if given). Returns the right-hand clip ids. */
export function splitAt(seq: Sequence, t: Flicks, ids?: Set<string>): string[] {
  const out: string[] = [];
  const linkMap = new Map<string, string>();
  for (const track of allTracks(seq)) {
    if (track.locked) continue;
    for (const c of [...track.clips]) {
      if (ids && !ids.has(c.id)) continue;
      const right = splitClipAt(track, c, t, linkMap);
      if (right) out.push(right.id);
    }
  }
  return out;
}

export function deleteClips(seq: Sequence, ids: Set<string>, ripple: boolean) {
  for (const track of allTracks(seq)) {
    if (track.locked) continue;
    const removed = track.clips.filter((c) => ids.has(c.id));
    if (!removed.length) continue;
    track.clips = track.clips.filter((c) => !ids.has(c.id));
    if (ripple) {
      // Close each gap, right-most first so positions stay valid.
      for (const c of removed.sort((a, b) => b.start - a.start)) rippleTrack(track, clipEnd(c), -c.duration);
    }
  }
}

/** Remove the empty gap on a track that contains time t. */
export function closeGapAt(track: Track, t: Flicks) {
  const prevEnd = Math.max(0, ...track.clips.filter((c) => clipEnd(c) <= t).map(clipEnd));
  const next = track.clips.find((c) => c.start >= t);
  if (!next) return;
  rippleTrack(track, next.start, prevEnd - next.start);
}

export function setClipSpeed(seq: Sequence, clipId: string, speed: number, media: MediaAsset | undefined, ripple: boolean) {
  const r = findClip(seq, clipId);
  if (!r || r.clip.type !== "media" || speed === 0) return;
  const c = r.clip;
  delete c.speedRamp; // a constant speed replaces any ramp
  const sourceSpan = c.duration * Math.abs(c.speed);
  let newDur = Math.round(sourceSpan / Math.abs(speed));
  if (media && media.duration > 0) newDur = Math.min(newDur, Math.floor((media.duration - c.sourceIn) / Math.abs(speed)));
  const delta = newDur - c.duration;
  const oldEnd = clipEnd(c);
  c.speed = speed;
  if (ripple) {
    c.duration = newDur;
    rippleTrack(r.track, oldEnd, delta, new Set([c.id]));
  } else {
    const next = r.track.clips[r.index + 1];
    c.duration = next ? Math.min(newDur, next.start - c.start) : newDur;
  }
}

/* ---------------- keyframes ---------------- */

/**
 * Set a parameter at local time t. If the parameter is animated (or autoKey is on)
 * a keyframe is created/replaced at t; otherwise the constant value changes.
 */
export function setAnimatable<T extends ParamValue>(a: Animatable<T>, t: Flicks, v: T, autoKey: boolean, tolerance: Flicks) {
  const animated = !!a.keyframes && a.keyframes.length > 0;
  if (!animated && !autoKey) { a.value = v; return; }
  if (!a.keyframes) a.keyframes = [];
  const existing = a.keyframes.find((k) => Math.abs(k.t - t) <= tolerance);
  if (existing) existing.v = v;
  else {
    const interp: Interpolation = a.keyframes[0]?.interp ?? "bezier";
    a.keyframes.push({ id: newId(), t, v, interp } as Keyframe<T>);
    a.keyframes.sort((x, y) => x.t - y.t);
  }
}

/** Toggle animation on a parameter (stopwatch button). Turning off keeps the value at t. */
export function toggleAnimated<T extends ParamValue>(a: Animatable<T>, t: Flicks) {
  if (a.keyframes && a.keyframes.length) {
    a.value = evaluate(a, t);
    delete a.keyframes;
  } else {
    a.keyframes = [{ id: newId(), t, v: a.value, interp: "bezier" } as Keyframe<T>];
  }
}

export function hasKeyAt(a: Animatable | undefined, t: Flicks, tolerance: Flicks): boolean {
  return !!a?.keyframes?.some((k) => Math.abs(k.t - t) <= tolerance);
}

export function removeKeyAt(a: Animatable, t: Flicks, tolerance: Flicks) {
  if (!a.keyframes) return;
  const v = evaluate(a, t);
  a.keyframes = a.keyframes.filter((k) => Math.abs(k.t - t) > tolerance);
  if (!a.keyframes.length) { delete a.keyframes; a.value = v; }
}

/* ---------------- snapping ---------------- */

export function snapPoints(seq: Sequence, playhead: Flicks, exclude: Set<string>): Flicks[] {
  const pts = new Set<Flicks>([0, playhead]);
  for (const t of allTracks(seq)) for (const c of t.clips) if (!exclude.has(c.id)) { pts.add(c.start); pts.add(clipEnd(c)); }
  for (const m of seq.markers) pts.add(m.t);
  if (seq.inPoint !== undefined) pts.add(seq.inPoint);
  if (seq.outPoint !== undefined) pts.add(seq.outPoint);
  return [...pts];
}

/** Return the snapped time if within `threshold` of a snap point. */
export function snap(t: Flicks, points: Flicks[], threshold: Flicks): { t: Flicks; snapped: boolean } {
  let best = t, bestD = threshold + 1;
  for (const p of points) { const d = Math.abs(p - t); if (d < bestD) { bestD = d; best = p; } }
  return bestD <= threshold ? { t: best, snapped: true } : { t, snapped: false };
}
