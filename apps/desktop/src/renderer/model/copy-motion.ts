/**
 * Copy motion from one character onto another (Inspector → Animation → Copy from…): the source's
 * embedded clip and/or keyed poses become per-frame rotations, the retarget solver fits them to
 * the target's body (joint limits, planted feet, hand contacts), and the result is baked into the
 * target's ordinary pose keys so it can be edited like anything keyed by hand.
 */
import type { Flicks, Keyframe, MediaAsset, ModelMotion, ModelObject, Quat, RetargetRole, RigBone, Scene3D, SourceFrame, Vec3 } from "@apex/contract";
import {
  allRoles, bakeRetarget, evaluate, FLICKS_PER_SECOND, flicksToSeconds, mapRig, quatFromEuler, quatMul, retargetClip, roleLabel,
  type BakedBone, type RigMap,
} from "@apex/contract";
import { newId } from "./factory";
import { poseOf } from "./posing";

export type RoleMap = Partial<Record<RetargetRole, string | null>>;

/** Bones of a model as the editor knows them (rest = the file's node transforms). */
export function nodeBones(asset: MediaAsset | undefined): RigBone[] {
  return (asset?.model?.bones ?? []).map((b) => ({ name: b.name, ...(b.parent ? { parent: b.parent } : {}), ...(b.pos ? { pos: b.pos } : {}), ...(b.rot ? { rot: b.rot } : {}) }));
}

/** Pairing used for a model: the file's own table (VRM), then what the user set (saved on the asset). */
export function roleOverrides(asset: MediaAsset | undefined, motion: ModelMotion | null | undefined): RoleMap {
  return { ...(motion?.overrides ?? {}), ...(asset?.rigMap ?? {}) };
}

/** Other characters in the scene that motion can be copied from (rigged models with bones). */
export function copySources(scene: Scene3D, media: readonly MediaAsset[], exceptId: string): ModelObject[] {
  return scene.objects.filter((o): o is ModelObject => o.kind === "model" && o.id !== exceptId && !o.isMap && (media.find((m) => m.id === o.mediaId)?.model?.bones?.length ?? 0) > 0);
}

/** Scene-time span covered by an object's pose keys, or null when nothing is keyed. */
export function poseKeySpan(o: ModelObject): [Flicks, Flicks] | null {
  let lo = Infinity, hi = -Infinity;
  for (const tr of Object.values(o.poses)) for (const a of [tr.rotation, tr.position]) for (const k of a.keyframes ?? []) { lo = Math.min(lo, k.t); hi = Math.max(hi, k.t); }
  return lo <= hi ? [lo, hi] : null;
}

/** How the source's motion runs in scene time: where frame 0 plays and frames per scene second. */
export interface SourceTiming { start: Flicks; fps: number }

/**
 * Frames of the source as the scene shows it: the embedded clip's frames (`base`, absolute local
 * rotations) with the object's pose offsets layered on top, or, with no clip, the pose keys on
 * the file's rest. `timing` maps frame i to scene time.
 */
export function sourceFrames(o: ModelObject, rest: readonly RigBone[], base: readonly SourceFrame[] | null, timing: SourceTiming, count: number): SourceFrame[] {
  const hips = mapRig(rest).roles.hips;
  const restRot = new Map(rest.map((b) => [b.name, b.rot ?? ([0, 0, 0, 1] as Quat)] as const));
  const restPos = new Map(rest.map((b) => [b.name, b.pos ?? ([0, 0, 0] as Vec3)] as const));
  const posed = Object.entries(o.poses).filter(([name, tr]) => restRot.has(name) && (tr.rotation.keyframes?.length || tr.rotation.value.some((x) => x !== 0) || tr.position.keyframes?.length || tr.position.value.some((x) => x !== 0)));
  const out: SourceFrame[] = [];
  for (let i = 0; i < count; i++) {
    const t = timing.start + Math.round((i / timing.fps) * FLICKS_PER_SECOND);
    const b = base?.[Math.min(i, base.length - 1)];
    const rot: Record<string, Quat> = b ? { ...b.rot } : Object.fromEntries(restRot);
    let hp: Vec3 | undefined = b?.hips ?? (hips ? restPos.get(hips) : undefined);
    for (const [name, tr] of posed) {
      const e = evaluate(tr.rotation, t) as Vec3;
      if (e[0] || e[1] || e[2]) rot[name] = quatMul(rot[name] ?? restRot.get(name)!, quatFromEuler(e));
      if (name === hips && hp) { const p = evaluate(tr.position, t) as Vec3; hp = [hp[0] + p[0], hp[1] + p[1], hp[2] + p[2]]; }
    }
    out.push({ rot, ...(hp ? { hips: hp } : {}) });
  }
  return out;
}

export interface CopyOptions {
  /** Seconds into the source's motion to copy from and to. */
  from: number; to: number;
  parts: { body: boolean; hands: boolean; face: boolean };
  /** Seconds added to where the keys land (0 = in step with the source). */
  offset: number;
  inPlace: boolean;
  /** 0..1: root motion follows the target's legs (1) or its overall height (0). */
  proportion: number;
}

export interface CopyInput {
  source: { obj: ModelObject; asset: MediaAsset; motion: ModelMotion };
  target: { obj: ModelObject; asset: MediaAsset; motion: ModelMotion };
  /** The source's motion in scene time (frames, timing) — see `prepareSource`. */
  frames: SourceFrame[]; timing: SourceTiming;
  opts: CopyOptions;
}

export type CopyResult =
  | { keys: Record<string, BakedBone>; start: Flicks; end: Flicks; bones: number; warnings: string[] }
  | { error: string };

/**
 * The source's frames and timing, ready for `copyMotion`. `motion.frames` is the embedded clip
 * (when one was sampled): while the object plays that clip in the scene, its timing and any pose
 * keys on top come along; a clip it doesn't play is copied as it is, from time 0. With no clip, the
 * object's pose keys are the motion.
 */
export function prepareSource(obj: ModelObject, asset: MediaAsset, motion: ModelMotion, fallbackFps: number, clipName?: string | null): { frames: SourceFrame[]; timing: SourceTiming; seconds: number } | { error: string } {
  const rest = nodeBones(asset);
  if (motion.frames?.length && clipName) {
    const fps = motion.fps ?? 30;
    const playing = obj.animation?.clipName === clipName ? obj.animation : undefined;
    if (!playing) {
      const timing = { start: 0, fps };
      return { frames: motion.frames, timing, seconds: (motion.frames.length - 1) / fps };
    }
    const sp = playing.speed;
    const speed = sp.keyframes?.length ? 1 : Math.max(0.01, Math.abs(sp.value));
    const timing = { start: playing.offset, fps: fps * speed };
    const frames = sourceFrames(obj, rest.length ? rest : motion.bones, motion.frames, timing, motion.frames.length);
    return { frames, timing, seconds: (frames.length - 1) / timing.fps };
  }
  const span = poseKeySpan(obj);
  if (!span || span[1] <= span[0]) return { error: `${asset.name} has no motion to copy: play one of its clips or key its poses first.` };
  const fps = fallbackFps > 0 ? fallbackFps : 30;
  const count = Math.floor(flicksToSeconds(span[1] - span[0]) * fps + 1e-6) + 1;
  const timing = { start: span[0], fps };
  return { frames: sourceFrames(obj, rest.length ? rest : motion.bones, null, timing, count), timing, seconds: (count - 1) / fps };
}

/** Motion to put on a character: a skeleton at rest, its pairing, and frames at `fps`. */
export interface MotionFrames { name: string; bones: readonly RigBone[]; overrides?: RoleMap; frames: readonly SourceFrame[]; fps: number }

/**
 * Retarget frames onto a character and bake them as pose keys from `start`: the keys to write,
 * or why it can't be done.
 */
export function bakeFrames(src: MotionFrames, target: { asset: MediaAsset; motion: ModelMotion }, start: Flicks, opts: { inPlace: boolean; proportion: number; parts?: CopyOptions["parts"]; tolerance?: number }): CopyResult {
  const n = src.frames.length;
  if (n < 2) return { error: "The motion is too short to copy." };
  const clip = retargetClip(
    { bones: src.bones, frames: src.frames, ...(src.overrides ? { overrides: src.overrides } : {}) },
    { bones: target.motion.bones, overrides: roleOverrides(target.asset, target.motion) },
    { fps: src.fps, inPlace: opts.inPlace, proportion: Math.max(0, Math.min(1, opts.proportion)), ...(opts.parts ? { parts: opts.parts } : {}), ...(target.motion.torsoRadius ? { torsoRadius: target.motion.torsoRadius } : {}) },
  );
  if ("error" in clip) return { error: clip.error.replace(/^(The motion's skeleton|This model)/, clip.side === "source" ? src.name : target.asset.name) };
  // Keys are offsets from the rest the scene applies them to (the file's node transforms).
  const rest = nodeBones(target.asset);
  const keys = bakeRetarget(rest.length ? rest : target.motion.bones, clip, { fps: src.fps, start, newId, ...(opts.tolerance !== undefined ? { tolerance: opts.tolerance } : {}) });
  const end = start + Math.round(((n - 1) / src.fps) * FLICKS_PER_SECOND);
  return { keys, start, end, bones: Object.keys(keys).length, warnings: clip.warnings };
}

/** Retarget and bake: the keys to write on the target, or why it can't be done. */
export function copyMotion(input: CopyInput): CopyResult {
  const { source, target, frames, timing, opts } = input;
  const n = frames.length;
  if (n < 2) return { error: "The motion is too short to copy." };
  const a = Math.max(0, Math.min(n - 1, Math.round(opts.from * timing.fps)));
  const b = Math.max(a, Math.min(n - 1, Math.round(opts.to * timing.fps)));
  if (b - a < 1) return { error: "Pick a longer time range to copy." };
  const start = timing.start + Math.round(((a / timing.fps) + opts.offset) * FLICKS_PER_SECOND);
  return bakeFrames({ name: source.asset.name, bones: source.motion.bones, overrides: roleOverrides(source.asset, source.motion), frames: frames.slice(a, b + 1), fps: timing.fps }, target, start, opts);
}

/** Write baked keys onto the target, replacing its keys on those bones between start and end. */
export function writeBaked(o: ModelObject, keys: Record<string, BakedBone>, start: Flicks, end: Flicks): void {
  for (const [bone, baked] of Object.entries(keys)) {
    const pose = poseOf(o, bone);
    for (const [kind, ks] of [["rotation", baked.rotation], ["position", baked.position]] as const) {
      if (!ks?.length) continue;
      const a = pose[kind];
      const kept = (a.keyframes ?? []).filter((k) => k.t < start - 1 || k.t > end + 1);
      a.keyframes = [...kept, ...(ks as Keyframe<Vec3>[])].sort((x, y) => x.t - y.t);
      if (a.keyframes.length === 1) a.value = a.keyframes[0]!.v;
    }
  }
}

/** One row of the pairing table. */
export interface PairRow { role: RetargetRole; label: string; source?: string; target?: string; required: boolean }

const REQUIRED = new Set<RetargetRole>(["hips", "spine", "head", "upperArmL", "upperArmR", "foreArmL", "foreArmR", "handL", "handR", "thighL", "thighR", "shinL", "shinR", "footL", "footR"]);

/** The pairing table: every role with the bone each side uses for it. */
export function pairRows(src: RigMap, tgt: RigMap): PairRow[] {
  return allRoles().flatMap((role) => {
    const s = src.roles[role], t = tgt.roles[role];
    const required = REQUIRED.has(role);
    return s || t || required ? [{ role, label: roleLabel(role), ...(s ? { source: s } : {}), ...(t ? { target: t } : {}), required }] : [];
  });
}

/**
 * The user's pairing for one model after picking `bone` for `role` (null = no bone): kept only
 * where it differs from the automatic pairing, so a re-import still picks up new bones.
 */
export function setPair(current: RoleMap | undefined, auto: RigMap, role: RetargetRole, bone: string | null): RoleMap {
  const next: RoleMap = { ...(current ?? {}) };
  if ((auto.roles[role] ?? null) === bone) delete next[role];
  else next[role] = bone;
  return next;
}
