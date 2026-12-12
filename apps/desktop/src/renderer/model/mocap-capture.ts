/**
 * Motion capture from video (Inspector → Animation → Capture from video…): the tracked track is
 * solved onto the mannequin with the review window's settings, then baked onto the character
 * like Copy from…. By default the result becomes a new take and the character's earlier
 * animation is kept as another take, one click away.
 */
import type { Flicks, MediaAsset, ModelMotion, ModelObject, ModelTake, MocapOptions, MocapResult, PoseTrack } from "@apex/contract";
import { solveMocap } from "@apex/contract";
import { bakeFrames, writeBaked, type CopyResult } from "./copy-motion";
import { newId } from "./factory";

export interface CaptureSettings extends MocapOptions {
  /** Keys: every frame, or only those that matter (error under 0.5°). */
  keyRate: "every" | "reduced";
}

export const DEFAULT_CAPTURE: CaptureSettings = { smoothing: 0.5, lockFeet: true, footSensitivity: 0.5, inPlace: false, facing: 0, heightMatch: true, keyRate: "reduced" };

/** Solve a track with the window's settings (the mannequin motion and its checks). */
export function solveCapture(track: PoseTrack, s: CaptureSettings): MocapResult | { error: string } {
  const { keyRate: _k, ...opts } = s; void _k;
  return solveMocap(track, opts);
}

/** Bake a solved capture onto a character from scene time `start`. */
export function bakeCapture(res: MocapResult, name: string, target: { asset: MediaAsset; motion: ModelMotion }, start: Flicks, s: CaptureSettings): CopyResult {
  return bakeFrames({ name, bones: res.bones, frames: res.frames, fps: res.fps }, target, start, { inPlace: !!s.inPlace, proportion: 1, tolerance: s.keyRate === "every" ? 0 : 0.5 });
}

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** Name for a new take: "Take 2", "Take 3", … */
export function nextTakeName(o: ModelObject): string {
  const used = new Set([o.takeName, ...(o.takes ?? []).map((t) => t.name)]);
  for (let i = 1; ; i++) if (!used.has(`Take ${i}`)) return `Take ${i}`;
}

/**
 * Put baked capture keys on a character. As a new take (the default), what the character had
 * is kept as a take of its own first; otherwise the keys replace the current animation's keys
 * over the captured span.
 */
export function applyCapture(o: ModelObject, r: Extract<CopyResult, { keys: unknown }>, asTake: boolean): void {
  if (asTake) {
    const had = Object.keys(o.poses).length > 0 || !!o.animation;
    if (had) (o.takes ??= []).push({ id: newId(), name: o.takeName ?? "Before capture", poses: clone(o.poses), ...(o.animation ? { animation: clone(o.animation) } : {}) });
    o.takeName = nextTakeName(o);
    o.poses = {};
  } else if (!o.takeName && o.takes?.length) o.takeName = "Take 1";
  // The keys are offsets from rest; an embedded clip still playing would add on top of them.
  if (o.animation) delete o.animation;
  writeBaked(o, r.keys, r.start, r.end);
}

/** Make a stored take the live one; the live one goes back into the list. */
export function switchTake(o: ModelObject, takeId: string): void {
  const i = (o.takes ?? []).findIndex((t) => t.id === takeId); if (i < 0) return;
  const t = o.takes![i]!;
  const current: ModelTake = { id: newId(), name: o.takeName ?? "Take 1", poses: o.poses, ...(o.animation ? { animation: o.animation } : {}) };
  o.takes!.splice(i, 1, current);
  o.poses = t.poses; o.takeName = t.name;
  if (t.animation) o.animation = t.animation; else delete o.animation;
}

/** Remove a stored take. */
export function deleteTake(o: ModelObject, takeId: string): void {
  o.takes = (o.takes ?? []).filter((t) => t.id !== takeId);
  if (!o.takes.length) { delete o.takes; delete o.takeName; }
}
