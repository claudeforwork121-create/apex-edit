/**
 * Motion tracking, project side: track samples, mapping between a clip's
 * displayed frame (0..1) and sequence pixels, and applying a track as position
 * keyframes (another clip follows the point), as an inverse move (stabilise
 * the tracked clip) or to a mask's centre/path.
 */
import type { Animatable, Clip, EffectInstance, Flicks, Keyframe, MediaAsset, MediaClip, MotionTrack, MotionTrackSample, Project, Sequence, Vec2 } from "@apex/contract";
import { evaluate } from "@apex/contract";
import { newId } from "./factory";

export const MASK_EFFECT = "utility.mask";

/** Size of the picture as displayed (rotation metadata applied). */
export function displayedSize(asset: MediaAsset | undefined): Vec2 | null {
  const v = asset?.video;
  if (!v || !v.width || !v.height) return null;
  return v.rotation === 90 || v.rotation === 270 ? [v.height, v.width] : [v.width, v.height];
}

/** The layer's box at scale 1 in sequence pixels (media fitted inside the frame; others fill it). */
export function layerBox(clip: Clip, project: Project, seqW: number, seqH: number): Vec2 {
  if (clip.type === "media") {
    const d = displayedSize(project.media.find((m) => m.id === clip.mediaId));
    if (d) { const k = Math.min(seqW / d[0], seqH / d[1]); return [d[0] * k, d[1] * k]; }
  }
  return [seqW, seqH];
}

const transformOf = (c: Clip) => ("transform" in c ? c.transform : undefined);

/** Layer uv (0..1 of the box) ↔ sequence pixels at clip-local time (mirrors the engine's layerToSequence). */
export function layerMap(clip: Clip, box: Vec2, local: Flicks, seqW: number, seqH: number) {
  const tf = transformOf(clip);
  const pos: Vec2 = tf ? evaluate(tf.position, local) : [0, 0], sc: Vec2 = tf ? evaluate(tf.scale, local) : [1, 1];
  const rot = tf ? (evaluate(tf.rotation, local) * Math.PI) / 180 : 0, anc: Vec2 = tf ? evaluate(tf.anchor, local) : [0, 0];
  const c = Math.cos(rot), s = Math.sin(rot);
  const toSeq = (u: Vec2): Vec2 => {
    const x = ((u[0] - 0.5) * box[0] - anc[0]) * sc[0], y = ((u[1] - 0.5) * box[1] - anc[1]) * sc[1];
    return [seqW / 2 + pos[0] + x * c - y * s, seqH / 2 + pos[1] + x * s + y * c];
  };
  const toUv = (p: Vec2): Vec2 => {
    const X = p[0] - seqW / 2 - pos[0], Y = p[1] - seqH / 2 - pos[1];
    const x = (X * c + Y * s) / (sc[0] || 1e-6), y = (-X * s + Y * c) / (sc[1] || 1e-6);
    return [(x + anc[0]) / box[0] + 0.5, (y + anc[1]) / box[1] + 0.5];
  };
  return { toSeq, toUv };
}

/* ------------------------------- samples ------------------------------- */

export function newMotionTrack(name: string, at: { t: Flicks; p: Vec2 }, aspect: number): MotionTrack {
  // Pattern ≈ 6% of the frame height, search ≈ 3x that: works for most hand-held footage.
  const ph = 0.06, sh = 0.18;
  return { id: newId(), name, pattern: [ph / aspect, ph], search: [sh / aspect, sh], samples: [{ t: at.t, p: at.p, score: 1 }] };
}

/** Linear interpolation between samples; null outside the tracked range. */
export function trackPositionAt(track: MotionTrack, t: Flicks): Vec2 | null {
  const s = track.samples;
  if (!s.length || t < s[0]!.t || t > s[s.length - 1]!.t) return null;
  let lo = 0, hi = s.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (s[mid]!.t <= t) lo = mid; else hi = mid; }
  const a = s[lo]!, b = s[hi]!;
  if (b.t === a.t) return [...a.p];
  const f = (t - a.t) / (b.t - a.t);
  return [a.p[0] + (b.p[0] - a.p[0]) * f, a.p[1] + (b.p[1] - a.p[1]) * f];
}

export function nearestSample(track: MotionTrack, t: Flicks): MotionTrackSample | null {
  let best: MotionTrackSample | null = null;
  for (const s of track.samples) if (!best || Math.abs(s.t - t) < Math.abs(best.t - t)) best = s;
  return best;
}

/** Replace samples within `tolerance` of each new one; keeps the list sorted. */
export function mergeSamples(track: MotionTrack, add: MotionTrackSample[], tolerance: Flicks): void {
  if (!add.length) return;
  const keep = track.samples.filter((s) => !add.some((a) => Math.abs(a.t - s.t) <= tolerance));
  track.samples = [...keep, ...add].sort((a, b) => a.t - b.t);
}

/** Drop samples after (dir 1) or before (dir -1) time t, exclusive. */
export function clearSamples(track: MotionTrack, t: Flicks, dir: 1 | -1, tolerance: Flicks): void {
  track.samples = track.samples.filter((s) => (dir > 0 ? s.t <= t + tolerance : s.t >= t - tolerance));
}

/** Gaussian smoothing over `radius` neighbouring samples (frames). */
export function smoothSamples(samples: MotionTrackSample[], radius: number): MotionTrackSample[] {
  const r = Math.round(radius);
  if (r <= 0 || samples.length < 3) return samples.map((s) => ({ ...s, p: [...s.p] as Vec2 }));
  const sigma = Math.max(0.5, r / 2);
  return samples.map((s, i) => {
    let x = 0, y = 0, w = 0;
    for (let k = -r; k <= r; k++) {
      const j = i + k;
      if (j < 0 || j >= samples.length) continue;
      const wk = Math.exp(-(k * k) / (2 * sigma * sigma));
      x += samples[j]!.p[0] * wk; y += samples[j]!.p[1] * wk; w += wk;
    }
    return { ...s, p: [x / w, y / w] as Vec2 };
  });
}

/* ------------------------------- targets ------------------------------- */

export type TrackTarget =
  | { kind: "stabilize" }
  | { kind: "position"; clipId: string }
  | { kind: "mask"; clipId: string; effectId: string };

export const targetKey = (t: TrackTarget) => t.kind === "stabilize" ? "stabilize" : t.kind === "position" ? `position:${t.clipId}` : `mask:${t.clipId}:${t.effectId}`;

export function parseTargetKey(k: string): TrackTarget | null {
  const [kind, clipId, effectId] = k.split(":");
  if (kind === "stabilize") return { kind };
  if (kind === "position" && clipId) return { kind, clipId };
  if (kind === "mask" && clipId && effectId) return { kind, clipId, effectId };
  return null;
}

const overlaps = (a: Clip, b: Clip) => a.start < b.start + b.duration && b.start < a.start + a.duration;

/** Where a track on `sourceClipId` can be applied, with labels for a menu. */
export function trackTargets(seq: Sequence, sourceClipId: string): { target: TrackTarget; label: string }[] {
  const tracks = seq.videoTracks;
  const src = tracks.flatMap((t) => t.clips).find((c) => c.id === sourceClipId);
  if (!src) return [];
  const out: { target: TrackTarget; label: string }[] = [{ target: { kind: "stabilize" }, label: "Stabilise this clip (position)" }];
  tracks.forEach((tr, ti) => {
    for (const c of tr.clips) {
      if (!overlaps(c, src)) continue;
      if (c.id !== src.id && "transform" in c && c.type !== "adjustment") {
        out.push({ target: { kind: "position", clipId: c.id }, label: `Position of "${c.name}" (V${ti + 1})` });
      }
      if (c.type === "media" || c.type === "solid") {
        c.effects.filter((e) => e.type === MASK_EFFECT).forEach((e, i) => {
          out.push({ target: { kind: "mask", clipId: c.id, effectId: e.id }, label: `Mask ${i + 1} on ${c.id === src.id ? "this clip" : `"${c.name}" (V${ti + 1})`}` });
        });
      }
    }
  });
  return out;
}

/** Replace keyframes within [t0, t1] (± tolerance) with `keys` (linear). */
function writeKeys<T extends Animatable["value"]>(a: Animatable<T>, keys: { t: Flicks; v: T }[], tolerance: Flicks): void {
  if (!keys.length) return;
  const t0 = keys[0]!.t - tolerance, t1 = keys[keys.length - 1]!.t + tolerance;
  const kept = (a.keyframes ?? []).filter((k) => k.t < t0 || k.t > t1);
  a.keyframes = [...kept, ...keys.map((k) => ({ id: newId(), t: k.t, v: k.v, interp: "linear" }) as Keyframe<T>)].sort((x, y) => x.t - y.t);
}

const parsePath = (s: string): Vec2[] => s.split(";").map((p) => p.split(",").map(Number) as Vec2).filter((p) => p.length === 2 && p.every(Number.isFinite));
const fmtPath = (pts: Vec2[]) => pts.map((p) => `${+p[0].toFixed(5)},${+p[1].toFixed(5)}`).join(";");

export interface ApplyOptions {
  /** Clip-local time (on the tracked clip) where the target is already in place. */
  refT: Flicks;
  /** Gaussian smoothing radius in frames (0 = raw). */
  smooth: number;
  /** Half a sequence frame, for matching keyframe times. */
  tolerance: Flicks;
}

/**
 * Write keyframes for a track into `project` (an immer draft or a plain object).
 * Returns the number of keyframes written, or an error message.
 */
export function applyTrack(project: Project, seq: Sequence, sourceClipId: string, trackId: string, target: TrackTarget, opts: ApplyOptions): number | string {
  const all = seq.videoTracks.flatMap((t) => t.clips);
  const src = all.find((c) => c.id === sourceClipId) as MediaClip | undefined;
  const track = src?.type === "media" ? src.motionTracks?.find((t) => t.id === trackId) : undefined;
  if (!src || !track) return "The track no longer exists.";
  if (track.samples.length < 2) return "Track the point over a few frames first.";
  const W = seq.settings.width, H = seq.settings.height;
  const samples = smoothSamples(track.samples, opts.smooth);
  const ref = samples.reduce((b, s) => (Math.abs(s.t - opts.refT) < Math.abs(b.t - opts.refT) ? s : b), samples[0]!);
  const srcBox = layerBox(src, project, W, H);
  const seqPoint = (s: MotionTrackSample) => layerMap(src, srcBox, s.t, W, H).toSeq(s.p);
  const refPoint = seqPoint(ref);

  if (target.kind === "stabilize") {
    if (!src.transform) return "This clip has no transform.";
    const fixed = layerMap(src, srcBox, ref.t, W, H);
    const r0 = fixed.toSeq(ref.p);
    const base = evaluate(src.transform.position, ref.t);
    const keys = samples.map((s) => { const p = fixed.toSeq(s.p); return { t: s.t, v: [base[0] - (p[0] - r0[0]), base[1] - (p[1] - r0[1])] as Vec2 }; });
    writeKeys(src.transform.position, keys, opts.tolerance);
    return keys.length;
  }

  const dst = all.find((c) => c.id === target.clipId);
  if (!dst) return "The target clip no longer exists.";
  const toLocal = (s: MotionTrackSample) => src.start + s.t - dst.start;
  const inside = samples.filter((s) => { const t = toLocal(s); return t >= 0 && t <= dst.duration; });
  if (!inside.length) return "The track doesn't overlap the target clip in time.";
  const refLocal = Math.max(0, Math.min(dst.duration, toLocal(ref)));

  if (target.kind === "position") {
    const tf = transformOf(dst);
    if (!tf) return "That clip can't be moved.";
    const base = evaluate(tf.position, refLocal);
    const keys = inside.map((s) => { const p = seqPoint(s); return { t: toLocal(s), v: [base[0] + p[0] - refPoint[0], base[1] + p[1] - refPoint[1]] as Vec2 }; });
    writeKeys(tf.position, keys, opts.tolerance);
    return keys.length;
  }

  const fx = dst.effects.find((e) => e.id === target.effectId) as EffectInstance | undefined;
  if (!fx) return "The mask no longer exists.";
  // Movement in the mask's own layer space.
  const same = dst.id === src.id;
  const dstBox = layerBox(dst, project, W, H);
  const uvAt = (s: MotionTrackSample): Vec2 => same ? s.p : layerMap(dst, dstBox, toLocal(s), W, H).toUv(seqPoint(s));
  const uvRef = same ? ref.p : layerMap(dst, dstBox, refLocal, W, H).toUv(refPoint);
  const shape = String(fx.params.shape ? evaluate(fx.params.shape, refLocal) : "ellipse");
  if (shape === "path") {
    fx.params.path ??= { value: "0.3,0.3;0.7,0.3;0.7,0.7;0.3,0.7" };
    const pts = parsePath(String(evaluate(fx.params.path as Animatable<string>, refLocal)));
    const keys = inside.map((s) => { const u = uvAt(s); const d: Vec2 = [u[0] - uvRef[0], u[1] - uvRef[1]]; return { t: toLocal(s), v: fmtPath(pts.map((p) => [p[0] + d[0], p[1] + d[1]] as Vec2)) }; });
    writeKeys(fx.params.path as Animatable<string>, keys, opts.tolerance);
    return keys.length;
  }
  fx.params.center ??= { value: [0.5, 0.5] };
  const base = evaluate(fx.params.center as Animatable<Vec2>, refLocal);
  const keys = inside.map((s) => { const u = uvAt(s); return { t: toLocal(s), v: [base[0] + u[0] - uvRef[0], base[1] + u[1] - uvRef[1]] as Vec2 }; });
  writeKeys(fx.params.center as Animatable<Vec2>, keys, opts.tolerance);
  return keys.length;
}
