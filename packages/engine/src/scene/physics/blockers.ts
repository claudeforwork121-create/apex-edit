/**
 * Models that aren't simulated still take part in the physics bake as moving colliders that
 * follow their animation and poses ("blockers"): a thrown prop bounces off a standing character,
 * a ragdoll lands on a posed table. Rigged characters get a capsule per bone sized from the
 * skin around it; anything else one shape fitted to the whole model.
 */
import type RAPIER from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import type { CollisionShape, ModelObject } from "@apex/contract";
import type { SimGraph } from "./simulate";

export interface Blocker { id: string; parts: { body: RAPIER.RigidBody; node: THREE.Object3D }[] }

const v3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const UP = v3(0, 1, 0);
const isBone = (o: THREE.Object3D | null | undefined): o is THREE.Bone => !!o && (o as THREE.Bone).isBone;
const worldPose = (o: THREE.Object3D) => { o.updateWorldMatrix(true, false); const p = v3(), q = new THREE.Quaternion(), s = v3(); o.matrixWorld.decompose(p, q, s); return { p, q }; };

function meshesOf(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry?.getAttribute("position") && !o.userData?.apexHelper && (o.userData?.lodLevel ?? 0) === 0 && o.visible) out.push(m); });
  return out;
}

/** Closest-point distance from p to segment ab. */
function segDist(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3): { d: number; t: number } {
  const ab = b.clone().sub(a); const L2 = ab.lengthSq(); const t = L2 > 0 ? THREE.MathUtils.clamp(p.clone().sub(a).dot(ab) / L2, 0, 1) : 0;
  return { d: p.distanceTo(a.clone().addScaledVector(ab, t)), t };
}

/**
 * Capsules on the bones of a skinned model, each as thick as the skin weighted to that bone
 * (a robust quantile of vertex distances), so hands stay thin and torsos stay wide.
 */
export function boneRadii(root: THREE.Object3D): Map<THREE.Bone, number> {
  const out = new Map<THREE.Bone, number>();
  const skinned = meshesOf(root).filter((m) => (m as THREE.SkinnedMesh).isSkinnedMesh) as THREE.SkinnedMesh[];
  if (!skinned.length) return out;
  const dist = new Map<THREE.Bone, number[]>();
  const tmp = v3();
  for (const m of skinned) {
    const pos = m.geometry.getAttribute("position"); const si = m.geometry.getAttribute("skinIndex"), sw = m.geometry.getAttribute("skinWeight");
    if (!si || !sw) continue;
    const bones = m.skeleton.bones; const step = Math.max(1, Math.floor(pos.count / 30000));
    for (let i = 0; i < pos.count; i += step) {
      let best = -1, bw = 0; for (let k = 0; k < 4; k++) { const w = sw.getComponent(i, k); if (w > bw) { bw = w; best = si.getComponent(i, k); } }
      const b = bones[best]; if (!b || bw < 0.4) continue;
      m.getVertexPosition(i, tmp); tmp.applyMatrix4(m.matrixWorld);
      const kid = longestChild(b); const a = worldPose(b).p; const e = kid ? worldPose(kid).p : a;
      const { d } = segDist(tmp, a, e);
      let arr = dist.get(b); if (!arr) dist.set(b, (arr = [])); arr.push(d);
    }
  }
  for (const [b, ds] of dist) {
    if (ds.length < 8) continue;
    ds.sort((x, y) => x - y); const r = ds[Math.floor(ds.length * 0.7)]!;
    if (r > 0) out.set(b, r);
  }
  return out;
}

/** Capsule ends for a bone in world space: its head and its longest child's head. */
export function boneSegment(b: THREE.Bone): [THREE.Vector3, THREE.Vector3] {
  const kid = longestChild(b); const a = worldPose(b).p; return [a, kid ? worldPose(kid).p : a.clone()];
}

function boneCapsules(R: typeof RAPIER, world: RAPIER.World, root: THREE.Object3D, friction: number): Blocker["parts"] {
  const parts: Blocker["parts"] = [];
  for (const [b, r] of boneRadii(root)) {
    const kid = longestChild(b); const { p, q } = worldPose(b);
    const e = kid ? worldPose(kid).p : p.clone();
    const len = p.distanceTo(e);
    // Capsule from the bone's head to its child's head, in the bone's frame.
    const inv = q.clone().invert(); const a = v3(), c = e.clone().sub(p).applyQuaternion(inv);
    const mid = a.clone().add(c).multiplyScalar(0.5); const dir = len > 1e-6 ? c.clone().normalize() : UP.clone();
    const rot = new THREE.Quaternion().setFromUnitVectors(UP, dir);
    const half = Math.max(1e-4, len / 2 - r * 0.5);
    const body = world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(p.x, p.y, p.z).setRotation(q));
    world.createCollider(R.ColliderDesc.capsule(half, r).setTranslation(mid.x, mid.y, mid.z).setRotation(rot).setFriction(friction).setCollisionGroups(0x0001ffff), body);
    parts.push({ body, node: b });
  }
  return parts;
}

function longestChild(b: THREE.Bone): THREE.Bone | null {
  let best: THREE.Bone | null = null, L = 0;
  for (const k of b.children) if (isBone(k) && k.position.length() > L) { L = k.position.length(); best = k; }
  return best;
}

/** One shape fitted to the whole model, on a body that follows the object's node. */
function wholeShape(R: typeof RAPIER, world: RAPIER.World, node: THREE.Object3D, root: THREE.Object3D, shape: CollisionShape, friction: number): Blocker["parts"] {
  const { p, q } = worldPose(node);
  const toBody = new THREE.Matrix4().compose(p, q, v3(1, 1, 1)).invert();
  const pts: number[] = [], idx: number[] = []; const tmp = v3();
  for (const m of meshesOf(root)) {
    const pos = m.geometry.getAttribute("position"); const base = pts.length / 3;
    const posed = (m as THREE.SkinnedMesh).isSkinnedMesh || !!m.geometry.morphAttributes?.position?.length;
    const stride = shape === "mesh" ? 1 : Math.max(1, Math.floor(pos.count / 4000));
    const mtx = toBody.clone().multiply(m.matrixWorld);
    for (let i = 0; i < pos.count; i += stride) { if (posed) m.getVertexPosition(i, tmp); else tmp.fromBufferAttribute(pos, i); tmp.applyMatrix4(mtx); pts.push(tmp.x, tmp.y, tmp.z); }
    if (shape === "mesh") { const ind = m.geometry.index; if (ind) for (let i = 0; i < ind.count; i++) idx.push(base + ind.getX(i)); else for (let i = 0; i < pos.count; i++) idx.push(base + i); }
  }
  if (pts.length < 9) return [];
  const box = new THREE.Box3(); for (let i = 0; i < pts.length; i += 3) box.expandByPoint(tmp.set(pts[i]!, pts[i + 1]!, pts[i + 2]!));
  const size = box.getSize(v3()), c = box.getCenter(v3());
  let desc: RAPIER.ColliderDesc | null;
  switch (shape) {
    case "sphere": desc = R.ColliderDesc.ball(Math.max(size.x, size.y, size.z) / 2).setTranslation(c.x, c.y, c.z); break;
    case "box": desc = R.ColliderDesc.cuboid(Math.max(1e-4, size.x / 2), Math.max(1e-4, size.y / 2), Math.max(1e-4, size.z / 2)).setTranslation(c.x, c.y, c.z); break;
    case "capsule": {
      const ax = size.x >= size.y && size.x >= size.z ? "x" : size.y >= size.z ? "y" : "z";
      const r = Math.max(1e-4, (ax === "x" ? Math.max(size.y, size.z) : ax === "y" ? Math.max(size.x, size.z) : Math.max(size.x, size.y)) / 2);
      const rot = new THREE.Quaternion().setFromUnitVectors(UP, ax === "x" ? v3(1, 0, 0) : ax === "y" ? UP : v3(0, 0, 1));
      desc = R.ColliderDesc.capsule(Math.max(1e-4, size[ax] / 2 - r), r).setTranslation(c.x, c.y, c.z).setRotation(rot); break;
    }
    case "mesh": desc = R.ColliderDesc.trimesh(new Float32Array(pts), new Uint32Array(idx)); break;
    default: desc = R.ColliderDesc.convexHull(new Float32Array(pts));
  }
  if (!desc) return [];
  const body = world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(p.x, p.y, p.z).setRotation(q));
  world.createCollider(desc.setFriction(friction).setCollisionGroups(0x0001ffff), body);
  return [{ body, node }];
}

/** Which models become blockers: everything not simulated or a map, unless collision is off. */
export function blockerModels(models: ModelObject[], modelsCollide: boolean): ModelObject[] {
  if (!modelsCollide) return [];
  return models.filter((m) => !m.ragdoll?.enabled && !m.rigidBody && !m.softBody?.enabled && !m.isMap && m.collision?.enabled !== false);
}

export function buildBlockers(R: typeof RAPIER, world: RAPIER.World, models: ModelObject[], graph: SimGraph, warnings: string[]): Blocker[] {
  const out: Blocker[] = [];
  for (const m of models) {
    const node = graph.objectNode(m.id), root = graph.modelRootOf(m.id);
    if (!node || !root || !node.visible) continue;
    node.updateWorldMatrix(true, true);
    const shape = m.collision?.shape ?? "auto";
    let parts: Blocker["parts"] = [];
    if (shape === "auto" || shape === "bones") parts = boneCapsules(R, world, root, 0.8);
    if (!parts.length) parts = wholeShape(R, world, node, root, shape === "auto" || shape === "bones" ? "convex" : shape, 0.8);
    if (parts.length) out.push({ id: m.id, parts });
    else warnings.push(`${m.name}: couldn't build a collision shape`);
  }
  return out;
}

/** Move every blocker to where its bones/objects are now (after the scene was evaluated). */
export function driveBlockers(blockers: Blocker[]): void {
  for (const b of blockers) for (const { body, node } of b.parts) {
    const { p, q } = worldPose(node);
    body.setNextKinematicTranslation({ x: p.x, y: p.y, z: p.z }); body.setNextKinematicRotation(q);
  }
}
