/**
 * Map geometry in the physics bake: level geometry (`ModelObject.isMap`) becomes
 * fixed triangle-mesh colliders, so ragdolls and props land on floors, roofs and
 * terrain instead of falling to the ground plane. Map parts whose pose is keyed
 * (a door swinging open) become kinematic bodies that follow the animation.
 *
 * Also answers "how high is the walkable surface below this point", which the
 * stumble controller uses to place catch steps on stairs, roofs and slopes.
 */
import type RAPIER from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import type { Animatable, ModelObject, Transform3D } from "@apex/contract";
import type { SimGraph } from "./simulate";

/** Triangles per map above which the first simplified level (if the model has one) is used instead of full detail. */
export const MAP_COLLIDER_FULL_DETAIL_MAX = 4_000_000;

export interface MapMover {
  node: THREE.Object3D;
  body: RAPIER.RigidBody;
}

export interface MapColliders {
  /** Fixed trimesh colliders (one per map) with world bounds, for ground queries. */
  statics: { collider: RAPIER.Collider; box: THREE.Box3 }[];
  /** Keyed map parts (doors): kinematic bodies driven from the scene graph every step. */
  movers: MapMover[];
  /** Lowest point of any map, or +Infinity with no maps. */
  minY: number;
  triangles: number;
}

const keyed = (a: Animatable | undefined): boolean => !!a?.keyframes && a.keyframes.length > 1;
const poseKeyed = (t: Transform3D): boolean => keyed(t.position) || keyed(t.rotation) || keyed(t.scale);

interface Soup { pts: number[]; idx: number[]; box: THREE.Box3 }

/**
 * Collects world-space (or `toLocal`-space) triangles under `root`, skipping simplified
 * LOD copies (`userData.lodLevel > 0`, unless `lodLevel` asks for that level) and any
 * subtree in `skip`.
 */
function gather(root: THREE.Object3D, toLocal: THREE.Matrix4 | null, skip: Set<THREE.Object3D>, lodLevel: number): Soup {
  const pts: number[] = [];
  const idx: number[] = [];
  const box = new THREE.Box3();
  const tmp = new THREE.Vector3();
  const m = new THREE.Matrix4();
  const visit = (o: THREE.Object3D): void => {
    if (skip.has(o)) return;
    const mesh = o as THREE.Mesh;
    const level = (mesh.userData?.lodLevel as number | undefined) ?? 0;
    // Full detail is level 0 (or unmarked). When a coarser level is wanted, a LOD node's level-0
    // child is replaced by its level-n sibling; meshes outside any LOD are always used.
    const lod = (mesh.parent as THREE.LOD | null)?.isLOD ? (mesh.parent as THREE.LOD) : null;
    let pick = 0;
    if (lod && lodLevel > 0 && lod.children.some((c) => (c.userData?.lodLevel ?? 0) === lodLevel)) pick = lodLevel;
    const want = level === pick;
    if (mesh.isMesh && mesh.geometry && want) {
      const pos = mesh.geometry.getAttribute("position");
      if (pos && pos.count >= 3) {
        m.copy(mesh.matrixWorld);
        if (toLocal) m.premultiply(toLocal);
        const base = pts.length / 3;
        for (let i = 0; i < pos.count; i++) {
          tmp.fromBufferAttribute(pos, i).applyMatrix4(m);
          pts.push(tmp.x, tmp.y, tmp.z);
          box.expandByPoint(tmp);
        }
        const ind = mesh.geometry.index;
        const { start, count } = mesh.geometry.drawRange;
        const n = ind ? ind.count : pos.count;
        const from = Math.max(0, start), to = Math.min(n, Number.isFinite(count) ? start + count : n);
        for (let i = from; i + 2 < to; i += 3) {
          if (ind) idx.push(base + ind.getX(i), base + ind.getX(i + 1), base + ind.getX(i + 2));
          else idx.push(base + i, base + i + 1, base + i + 2);
        }
      }
    }
    for (const c of o.children) visit(c);
  };
  visit(root);
  return { pts, idx, box };
}

function hasLodLevel(root: THREE.Object3D, level: number): boolean {
  let found = false;
  root.traverse((o) => { if (!found && (o.userData?.lodLevel ?? 0) === level) found = true; });
  return found;
}

function trimeshDesc(R: typeof RAPIER, s: Soup): RAPIER.ColliderDesc | null {
  if (s.idx.length < 3) return null;
  // Two-sided internal-edge fixing: map walls and floors come with any winding, and a body
  // sliding across the seam between two floor triangles must not catch on it.
  const flags = R.TriMeshFlags.FIX_INTERNAL_EDGES_TWO_SIDED | R.TriMeshFlags.DELETE_DEGENERATE_TRIANGLES;
  return R.ColliderDesc.trimesh(new Float32Array(s.pts), new Uint32Array(s.idx), flags);
}

/**
 * Builds colliders for every map in the scene. Call after `graph.update(t0)`.
 * Collision group bits match the ground slab (member of group 1, collides with all).
 */
export function buildMapColliders(R: typeof RAPIER, world: RAPIER.World, maps: ModelObject[], graph: SimGraph, warnings: string[]): MapColliders {
  const out: MapColliders = { statics: [], movers: [], minY: Infinity, triangles: 0 };
  for (const m of maps) {
    const root = graph.modelRootOf(m.id);
    if (!root) { warnings.push(`${m.name}: map not loaded, so nothing collides with it`); continue; }
    root.updateWorldMatrix(true, true);
    // Keyed parts move with their animation; everything else is one fixed mesh.
    const moving = new Set<THREE.Object3D>();
    for (const [name, pose] of Object.entries(m.poses ?? {})) {
      if (!poseKeyed(pose)) continue;
      const part = root.getObjectByName(name);
      if (part) moving.add(part);
    }
    let level = 0;
    let soup = gather(root, null, moving, 0);
    if (soup.idx.length / 3 > MAP_COLLIDER_FULL_DETAIL_MAX && hasLodLevel(root, 1)) {
      level = 1;
      soup = gather(root, null, moving, 1);
      warnings.push(`${m.name}: over ${(MAP_COLLIDER_FULL_DETAIL_MAX / 1e6).toFixed(0)}M triangles, so physics collides with its first simplified level`);
    }
    const desc = trimeshDesc(R, soup);
    if (desc) {
      const body = world.createRigidBody(R.RigidBodyDesc.fixed());
      const collider = world.createCollider(desc.setFriction(0.9).setRestitution(0.05).setCollisionGroups(0x0001ffff), body);
      out.statics.push({ collider, box: soup.box });
      out.triangles += soup.idx.length / 3;
      out.minY = Math.min(out.minY, soup.box.min.y);
    }
    for (const part of moving) {
      part.updateWorldMatrix(true, false);
      const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
      part.matrixWorld.decompose(p, q, s);
      const toBody = new THREE.Matrix4().compose(p, q, new THREE.Vector3(1, 1, 1)).invert();
      const ps = gather(part, toBody, new Set(), level);
      const pd = trimeshDesc(R, ps);
      if (!pd) continue;
      const body = world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(p.x, p.y, p.z).setRotation(q));
      world.createCollider(pd.setFriction(0.9).setRestitution(0.05).setCollisionGroups(0x0001ffff), body);
      out.movers.push({ node: part, body });
      out.triangles += ps.idx.length / 3;
    }
  }
  return out;
}

/** Moves keyed map parts to their pose at the current graph time (call after `graph.update`). */
export function driveMapMovers(movers: MapMover[]): void {
  const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
  for (const mv of movers) {
    mv.node.updateWorldMatrix(true, false);
    mv.node.matrixWorld.decompose(p, q, s);
    mv.body.setNextKinematicTranslation({ x: p.x, y: p.y, z: p.z });
    mv.body.setNextKinematicRotation({ x: q.x, y: q.y, z: q.z, w: q.w });
  }
}

/** Height of the highest surface at or below (x, y, z): fixed map geometry, else the ground slab top. */
export type GroundQuery = (x: number, y: number, z: number) => number;

export function makeGroundQuery(R: typeof RAPIER, slabTop: number, statics: MapColliders["statics"]): GroundQuery {
  if (!statics.length) return () => slabTop;
  const ray = new R.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
  return (x, y, z) => {
    let best = slabTop;
    if (y <= best) return best;
    for (const s of statics) {
      const b = s.box;
      if (x < b.min.x || x > b.max.x || z < b.min.z || z > b.max.z || b.min.y > y || b.max.y < best) continue;
      ray.origin = { x, y, z };
      const toi = s.collider.castRay(ray, y - best, false);
      if (toi >= 0) best = Math.max(best, y - toi);
    }
    return best;
  };
}
