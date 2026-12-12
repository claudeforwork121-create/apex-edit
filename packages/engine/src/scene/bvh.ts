/**
 * BVH motion files (CMU and other mocap libraries) as models: the skeleton, its clip, and a plain
 * stick figure so the motion shows in the view. BVH has no fixed unit, so a skeleton whose rest
 * height isn't already 1–2.5 m is scaled to 1.75 m (CMU files are in odd inch-like units).
 */
import * as THREE from "three";

export interface BvhModel { root: THREE.Group; animations: THREE.AnimationClip[]; scale: number }

export async function parseBvh(src: string, name = "Motion"): Promise<BvhModel> {
  const { BVHLoader } = await import("three/examples/jsm/loaders/BVHLoader.js");
  const res = new BVHLoader().parse(src);
  const bones = res.skeleton.bones;
  // End sites all come back named "ENDSITE": give them unique names.
  for (const b of bones) if (b.name === "ENDSITE") b.name = `${b.parent?.name ?? "Bone"}_End`;
  const hips = bones[0]!;
  const top = new THREE.Group(); top.name = name;
  const armature = new THREE.Group(); armature.name = "Armature"; armature.add(hips); top.add(armature);
  top.updateMatrixWorld(true);
  let lo = Infinity, hi = -Infinity; const v = new THREE.Vector3();
  for (const b of bones) { b.getWorldPosition(v); lo = Math.min(lo, v.y); hi = Math.max(hi, v.y); }
  const h = hi - lo;
  const scale = h >= 1 && h <= 2.5 ? 1 : h > 1e-6 ? 1.75 / h : 1;
  if (scale !== 1) {
    for (const b of bones) b.position.multiplyScalar(scale);
    for (const t of res.clip.tracks) if (t.name.endsWith(".position")) for (let i = 0; i < t.values.length; i++) t.values[i] = t.values[i]! * scale;
  }
  // Stick figure: a rod from each joint to each child, riding the joint.
  const rodMat = new THREE.MeshStandardMaterial({ name: "Motion skeleton", color: 0x8fa3b8, roughness: 0.6 });
  const jointMat = new THREE.MeshStandardMaterial({ name: "Motion joints", color: 0xe0b060, roughness: 0.5 });
  const r = 0.018;
  const ball = new THREE.SphereGeometry(r * 1.25, 12, 8);
  for (const b of bones) {
    if (b.name.endsWith("_End")) continue;
    const j = new THREE.Mesh(ball, jointMat); j.name = `${b.name}_joint`; b.add(j);
    for (const c of b.children) {
      if (!(c as THREE.Bone).isBone) continue;
      const len = c.position.length(); if (len < 1e-4) continue;
      const g = new THREE.CylinderGeometry(r * 0.8, r, len, 8, 1); g.translate(0, len / 2, 0);
      const rod = new THREE.Mesh(g, rodMat); rod.name = `${b.name}_rod`;
      rod.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), c.position.clone().normalize());
      b.add(rod);
    }
  }
  res.clip.name = name;
  return { root: top, animations: [res.clip], scale };
}
