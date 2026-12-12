/**
 * Retargeting: copy animation from one humanoid character (usually the Apex mannequin) onto
 * another. Limb directions are copied in body space (not raw joint angles), so different rest
 * poses and proportions work; feet and hand contacts are re-solved on the target.
 * Engine account owns this file; see docs/MOCAP-INTERFACE.md.
 */
import type { BoneMap, ModelObject, RetargetOptions } from "@apex/contract";
import type { BoneInfo } from "./body-motion";

/** Automatic bone pairs (target bone → source bone) and the target's core bones nobody maps to. */
export function autoMap(target: BoneInfo[], source: BoneInfo[]): { map: BoneMap; missing: string[] } {
  void target; void source;
  return { map: {}, missing: [] }; // stub: real pairing lands in stage 0
}

/** Bake: write the source's animation onto the target as keyframes. Call inside one undo step (apply). */
export function retarget(src: ModelObject, srcBones: BoneInfo[], dst: ModelObject, dstBones: BoneInfo[], opts: RetargetOptions = {}): { keys: number } | { error: string } {
  void src; void srcBones; void dst; void dstBones; void opts;
  return { error: "Retargeting arrives with stage 0." };
}

/** Bake a live link (dst.follow) into keyframes and remove the link. */
export function bakeFollow(dst: ModelObject, dstBones: BoneInfo[], src: ModelObject, srcBones: BoneInfo[]): { keys: number } | { error: string } {
  if (!dst.follow) return { error: "This character isn't linked to anything." };
  const r = retarget(src, srcBones, dst, dstBones, dst.follow);
  if ("keys" in r) delete dst.follow;
  return r;
}
