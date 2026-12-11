/**
 * Skeletons for copying motion between models: the bind-pose rest (a file's node transforms can
 * hold a posed frame), the file's own humanoid table (VRM), the torso's radius from the skinned
 * mesh, and an embedded clip sampled into per-frame local rotations.
 */
import * as THREE from "three";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import { mapRig, type ModelMotion, type Quat, type RetargetRole, type RigBone, type SourceFrame, type Vec3 } from "@apex/contract";

/** Puts every skinned skeleton under `root` into the pose its mesh was bound in. */
export function bindPose(root: THREE.Object3D): void {
  const world = new Map<THREE.Object3D, THREE.Matrix4>();
  root.traverse((o) => { const m = o as THREE.SkinnedMesh; if (m.isSkinnedMesh) m.skeleton.bones.forEach((b, i) => { if (!world.has(b) && m.skeleton.boneInverses[i]) world.set(b, m.skeleton.boneInverses[i]!.clone().invert()); }); });
  if (!world.size) return;
  root.updateMatrixWorld(true);
  const done = new Set<THREE.Object3D>();
  const visit = (b: THREE.Object3D) => {
    if (done.has(b)) return; done.add(b);
    const p = b.parent; if (p && world.has(p)) visit(p);
    const pw = p ? (world.get(p) ?? p.matrixWorld) : new THREE.Matrix4();
    const local = pw.clone().invert().multiply(world.get(b)!);
    local.decompose(b.position, b.quaternion, b.scale);
  };
  for (const b of world.keys()) visit(b);
  root.updateMatrixWorld(true);
}

/** Named bones under `root`, parents first, with their current local transforms as rest. */
export function rigBones(root: THREE.Object3D): { bones: RigBone[]; objs: THREE.Bone[] } {
  const bones: RigBone[] = []; const objs: THREE.Bone[] = []; const seen = new Set<string>();
  root.traverse((o) => {
    const b = o as THREE.Bone;
    if (!b.isBone || !b.name || seen.has(b.name)) return;
    seen.add(b.name); objs.push(b);
    const parent = (b.parent as THREE.Bone | null)?.isBone && b.parent!.name ? { parent: b.parent!.name } : {};
    bones.push({ name: b.name, ...parent, pos: b.position.toArray() as Vec3, rot: b.quaternion.toArray() as Quat });
  });
  return { bones, objs };
}

const VRM_PAIRS: [RetargetRole, string][] = [["hips", "hips"], ["spine", "spine"], ["chest", "chest"], ["neck", "neck"], ["head", "head"], ["jaw", "jaw"]];
for (const S of ["L", "R"] as const) {
  const w = S === "L" ? "left" : "right";
  VRM_PAIRS.push([`shoulder${S}`, `${w}Shoulder`], [`upperArm${S}`, `${w}UpperArm`], [`foreArm${S}`, `${w}LowerArm`], [`hand${S}`, `${w}Hand`],
    [`thigh${S}`, `${w}UpperLeg`], [`shin${S}`, `${w}LowerLeg`], [`foot${S}`, `${w}Foot`], [`toe${S}`, `${w}Toes`]);
}

/** Role → bone name from a VRM's humanoid table (`name(vrmBone)` gives the node name). */
export function vrmOverrides(name: (vrmBone: string) => string | undefined): Partial<Record<RetargetRole, string>> {
  const out: Partial<Record<RetargetRole, string>> = {};
  for (const [r, k] of VRM_PAIRS) { const n = name(k); if (n) out[r] = n; }
  return out;
}

/** 35th percentile of the distance of torso-weighted vertices from the hips–chest line. */
export function torsoRadius(bones: readonly RigBone[], at: (i: number) => Vec3, bone: (i: number) => number, n: number): number | undefined {
  const map = mapRig(bones); if (map.missing.length) return undefined;
  const world = restWorld(bones);
  const torsoBones = new Set([map.roles.hips, ...map.spine, map.roles.chest].filter(Boolean).map((b) => bones.findIndex((x) => x.name === b)));
  const a = world[bones.findIndex((b) => b.name === map.roles.hips)]!;
  const top = map.spine.length ? map.spine[map.spine.length - 1]! : map.roles.chest!;
  const c = world[bones.findIndex((b) => b.name === top)]!;
  const d: number[] = [];
  // Large meshes: every vertex isn't needed for a percentile.
  const step = Math.max(1, Math.floor(n / 60000));
  for (let i = 0; i < n; i += step) if (torsoBones.has(bone(i))) d.push(segDist(at(i), a, c));
  if (d.length < 20) return undefined;
  d.sort((x, y) => x - y); return d[Math.floor(d.length * 0.35)];
}

/** Torso radius of the first skinned mesh under `root`, in the space of the bones' top parent. */
export function measureTorso(root: THREE.Object3D, bones: readonly RigBone[], top: THREE.Object3D): number | undefined {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(top.matrixWorld).invert();
  let torso: number | undefined;
  root.traverse((o) => {
    const m = o as THREE.SkinnedMesh; if (!m.isSkinnedMesh || torso !== undefined) return;
    m.skeleton.update();
    const pos = m.geometry.getAttribute("position"); const si = m.geometry.getAttribute("skinIndex"); const sw = m.geometry.getAttribute("skinWeight");
    if (!pos || !si || !sw) return;
    const idx = new Map(bones.map((b, i) => [b.name, i] as const));
    const v = new THREE.Vector3();
    const at = (i: number): Vec3 => { m.applyBoneTransform(i, v.fromBufferAttribute(pos as THREE.BufferAttribute, i)).applyMatrix4(m.matrixWorld).applyMatrix4(inv); return [v.x, v.y, v.z]; };
    const dom = (i: number) => { let best = 0, w = -1; for (let k = 0; k < 4; k++) { const x = sw.getComponent(i, k); if (x > w) { w = x; best = si.getComponent(i, k); } } return idx.get(m.skeleton.bones[best]?.name ?? "") ?? -1; };
    torso = torsoRadius(bones, at, dom, pos.count);
  });
  return torso;
}

/**
 * A loaded model's skeleton at bind pose, and optionally one clip sampled at `fps`. Works on a
 * copy, so the cached model is left as it was.
 */
export function sampleModelMotion(m: { root: THREE.Object3D; animations: THREE.AnimationClip[]; vrm?: unknown }, opts: { clipName?: string; fps?: number; maxFrames?: number } = {}): ModelMotion | null {
  // The VRM table names nodes on the original; names survive the copy.
  const humanoid = (m.vrm as { humanoid?: { getRawBoneNode?: (n: string) => THREE.Object3D | null } } | undefined)?.humanoid;
  const inst = cloneSkinned(m.root);
  bindPose(inst);
  const { bones, objs } = rigBones(inst);
  if (!bones.length) return null;
  const overrides = humanoid?.getRawBoneNode ? vrmOverrides((k) => { try { return humanoid.getRawBoneNode!(k)?.name || undefined; } catch { return undefined; } }) : {};
  const torso = measureTorso(inst, bones, objs[0]!.parent ?? inst);
  const out: ModelMotion = { bones, ...(Object.keys(overrides).length ? { overrides } : {}), ...(torso !== undefined ? { torsoRadius: torso } : {}) };
  const clip = opts.clipName !== undefined ? (m.animations.find((a) => a.name === opts.clipName) ?? null) : null;
  if (!clip) return out;
  const fps = opts.fps && opts.fps > 0 ? opts.fps : 30;
  const map = mapRig(bones, overrides);
  const hipsObj = map.roles.hips ? objs.find((b) => b.name === map.roles.hips) : objs[0];
  const mixer = new THREE.AnimationMixer(inst);
  const action = mixer.clipAction(clip); action.setLoop(THREE.LoopOnce, 1); action.clampWhenFinished = true; action.play();
  const n = Math.min(opts.maxFrames ?? 30 * 60 * 30, Math.floor(clip.duration * fps + 1e-6) + 1);
  const frames: SourceFrame[] = [];
  for (let f = 0; f < n; f++) {
    mixer.setTime(Math.min(f / fps, Math.max(0, clip.duration - 1e-4)));
    const rot: Record<string, Quat> = {};
    for (const b of objs) rot[b.name] = b.quaternion.toArray() as Quat;
    frames.push({ rot, ...(hipsObj ? { hips: hipsObj.position.toArray() as Vec3 } : {}) });
  }
  mixer.stopAllAction(); mixer.uncacheRoot(inst);
  return { ...out, frames, fps };
}

function restWorld(bones: readonly RigBone[]): Vec3[] {
  const m = new Map<string, THREE.Matrix4>(); const out: Vec3[] = [];
  for (const b of bones) {
    const l = new THREE.Matrix4().compose(new THREE.Vector3(...(b.pos ?? [0, 0, 0])), new THREE.Quaternion(...(b.rot ?? [0, 0, 0, 1])), new THREE.Vector3(1, 1, 1));
    const w = b.parent && m.get(b.parent) ? new THREE.Matrix4().multiplyMatrices(m.get(b.parent)!, l) : l; m.set(b.name, w);
    const p = new THREE.Vector3().setFromMatrixPosition(w); out.push([p.x, p.y, p.z]);
  }
  return out;
}
const segDist = (p: Vec3, a: Vec3, b: Vec3) => {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const; const ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]] as const;
  const k = Math.max(0, Math.min(1, (ab[0] * ap[0] + ab[1] * ap[1] + ab[2] * ap[2]) / Math.max(1e-12, ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2)));
  return Math.hypot(ap[0] - ab[0] * k, ap[1] - ab[1] * k, ap[2] - ab[2] * k);
};
