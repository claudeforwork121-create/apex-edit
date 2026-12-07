/**
 * Contact between models while moving them in the viewport: a dragged object stops where it
 * touches another model (or the ground plane) instead of passing through, and slides along it.
 *
 * At drag start every model's surface is snapshotted in its own node space (skinned meshes as
 * currently posed) with a BVH, so each test during the drag is a BVH-vs-BVH overlap query.
 * Pairs that already overlap when the drag starts are ignored, so a stuck object can be pulled
 * free.
 */
import * as THREE from "three";
import { MeshBVH } from "three-mesh-bvh";

interface Part { geo: THREE.BufferGeometry; bvh: MeshBVH; local: THREE.Matrix4; box: THREE.Box3 }
export interface Solid { id: string; node: THREE.Object3D; parts: Part[]; minY: number }

const MAX_VERTS = 120_000;

/** Snapshot a model's visible surface in its node's space. */
export function snapshotSolid(id: string, node: THREE.Object3D, visible: (m: THREE.Mesh) => boolean): Solid | null {
  node.updateWorldMatrix(true, true);
  const inv = node.matrixWorld.clone().invert();
  const parts: Part[] = []; let minY = Infinity;
  const tmp = new THREE.Vector3();
  node.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !m.geometry || o.userData?.apexHelper || (o.userData?.lodLevel ?? 0) > 0 || !visible(m)) return;
    const src = m.geometry; const pos = src.getAttribute("position"); if (!pos || pos.count < 3) return;
    if (pos.count > MAX_VERTS) return;
    const skinned = (m as THREE.SkinnedMesh).isSkinnedMesh || !!src.morphAttributes?.position?.length;
    let geo: THREE.BufferGeometry; let local: THREE.Matrix4;
    if (skinned) {
      // Posed vertices (skinning + blend shapes) baked into node space.
      const arr = new Float32Array(pos.count * 3); const toNode = inv.clone().multiply(m.matrixWorld);
      for (let i = 0; i < pos.count; i++) { m.getVertexPosition(i, tmp); tmp.applyMatrix4(toNode); arr.set([tmp.x, tmp.y, tmp.z], i * 3); }
      geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.BufferAttribute(arr, 3));
      if (src.index) geo.setIndex(src.index.clone());
      local = new THREE.Matrix4();
    } else { geo = src; local = inv.clone().multiply(m.matrixWorld); }
    const g = geo as THREE.BufferGeometry & { boundsTree?: MeshBVH };
    const bvh = (!skinned && g.boundsTree) || new MeshBVH(geo);
    if (!skinned && !g.boundsTree) g.boundsTree = bvh;
    const box = new THREE.Box3(); bvh.getBoundingBox(box); box.applyMatrix4(local);
    parts.push({ geo, bvh, local, box });
  });
  if (!parts.length) return null;
  // Lowest point in world space now (for the ground plane), as an offset from the node.
  const w = node.matrixWorld;
  for (const p of parts) {
    const pos = p.geo.getAttribute("position"); const step = Math.max(1, Math.floor(pos.count / 20000)); const m = w.clone().multiply(p.local);
    for (let i = 0; i < pos.count; i += step) minY = Math.min(minY, tmp.fromBufferAttribute(pos, i).applyMatrix4(m).y);
  }
  return { id, node, parts, minY: minY - new THREE.Vector3().setFromMatrixPosition(w).y };
}

/** Do two solids overlap with `a`'s node at world matrix `aWorld` (b where it is)? */
export function solidsOverlap(a: Solid, aWorld: THREE.Matrix4, b: Solid): boolean {
  const bWorld = b.node.matrixWorld;
  for (const pa of a.parts) {
    const aBox = pa.box.clone().applyMatrix4(aWorld);
    for (const pb of b.parts) {
      if (!aBox.intersectsBox(pb.box.clone().applyMatrix4(bWorld))) continue;
      // b's geometry into a's part space.
      const m = aWorld.clone().multiply(pa.local).invert().multiply(bWorld).multiply(pb.local);
      if (pa.bvh.intersectsGeometry(pb.geo, m)) return true;
    }
  }
  return false;
}

interface Pose { p: THREE.Vector3; q: THREE.Quaternion; s: THREE.Vector3 }
const poseOf = (o: THREE.Object3D): Pose => ({ p: o.position.clone(), q: o.quaternion.clone(), s: o.scale.clone() });

/**
 * One drag of one object: keeps it out of the other solids (and above the ground plane).
 * Call `resolve()` after the gizmo moved the node; it pulls the node back to the furthest
 * contact-free pose along the move, per axis so it slides along what it touches.
 */
export class DragContact {
  private last: Pose;
  private readonly ignore = new Set<string>();
  private readonly groundOk: boolean;
  constructor(private readonly self: Solid, private readonly others: Solid[], private readonly ground: number | null) {
    this.last = poseOf(self.node);
    self.node.updateWorldMatrix(true, false);
    for (const o of others) if (solidsOverlap(self, self.node.matrixWorld, o)) this.ignore.add(o.id);
    this.groundOk = ground === null || this.lowest(self.node.matrixWorld) >= ground - 1e-4;
  }

  private lowest(world: THREE.Matrix4): number {
    // minY was measured at drag start; rotation changes it, so recompute for rotated poses.
    let y = Infinity; const tmp = new THREE.Vector3();
    for (const p of this.self.parts) {
      const pos = p.geo.getAttribute("position"); const step = Math.max(1, Math.floor(pos.count / 4000)); const m = world.clone().multiply(p.local);
      for (let i = 0; i < pos.count; i += step) y = Math.min(y, tmp.fromBufferAttribute(pos, i).applyMatrix4(m).y);
    }
    return y;
  }

  private worldAt(p: Pose): THREE.Matrix4 {
    const n = this.self.node; const parent = n.parent; parent?.updateWorldMatrix(true, false);
    const local = new THREE.Matrix4().compose(p.p, p.q, p.s);
    return parent ? parent.matrixWorld.clone().multiply(local) : local;
  }

  /** Free at this pose? */
  free(p: Pose): boolean {
    const w = this.worldAt(p);
    if (this.ground !== null && this.groundOk && this.lowest(w) < this.ground - 1e-4) return false;
    for (const o of this.others) if (!this.ignore.has(o.id) && solidsOverlap(this.self, w, o)) return false;
    return true;
  }

  /** Returns true if the node had to be held back. */
  resolve(): boolean {
    const n = this.self.node; const want = poseOf(n);
    if (this.free(want)) { this.last = want; return false; }
    const lerp = (a: Pose, b: Pose, t: number): Pose => ({ p: a.p.clone().lerp(b.p, t), q: a.q.clone().slerp(b.q, t), s: a.s.clone().lerp(b.s, t) });
    const furthest = (a: Pose, b: Pose): Pose => {
      if (this.free(b)) return b;
      let lo = 0, hi = 1; for (let i = 0; i < 12; i++) { const m = (lo + hi) / 2; if (this.free(lerp(a, b, m))) lo = m; else hi = m; }
      return lerp(a, b, lo);
    };
    // Move one axis at a time so the object slides along a wall or the floor.
    let cur = this.last;
    const d = want.p.clone().sub(cur.p);
    const axes = [0, 1, 2].sort((i, j) => Math.abs(d.getComponent(j)) - Math.abs(d.getComponent(i)));
    for (const k of axes) { const next = { ...cur, p: cur.p.clone() }; next.p.setComponent(k, want.p.getComponent(k)); cur = furthest(cur, next); }
    if (!want.q.equals(cur.q) || !want.s.equals(cur.s)) cur = furthest(cur, { p: cur.p, q: want.q, s: want.s });
    n.position.copy(cur.p); n.quaternion.copy(cur.q); n.scale.copy(cur.s); n.updateMatrixWorld(true);
    this.last = cur;
    return true;
  }
}

/** Does a capsule (world segment a–b, radius r) touch a solid where it is? */
export function capsuleHitsSolid(a: THREE.Vector3, b: THREE.Vector3, r: number, s: Solid): boolean {
  const capBox = new THREE.Box3().setFromPoints([a, b]).expandByScalar(r);
  for (const p of s.parts) {
    const toWorld = s.node.matrixWorld.clone().multiply(p.local);
    if (!capBox.intersectsBox(p.box.clone().applyMatrix4(s.node.matrixWorld))) continue;
    const inv = toWorld.clone().invert(); const k = new THREE.Vector3().setFromMatrixScale(toWorld); const scale = Math.max(1e-9, (k.x + k.y + k.z) / 3);
    const seg = new THREE.Line3(a.clone().applyMatrix4(inv), b.clone().applyMatrix4(inv)); const rl = r / scale;
    const lb = new THREE.Box3().setFromPoints([seg.start, seg.end]).expandByScalar(rl);
    const hit = p.bvh.shapecast({
      intersectsBounds: (box) => box.intersectsBox(lb),
      intersectsTriangle: (tri) => (tri as unknown as { closestPointToSegment(l: THREE.Line3): number }).closestPointToSegment(seg) < rl,
    });
    if (hit) return true;
  }
  return false;
}

/** Shortest distance between segments p0–p1 and q0–q1. */
export function segmentDistance(p0: THREE.Vector3, p1: THREE.Vector3, q0: THREE.Vector3, q1: THREE.Vector3): number {
  const a = new THREE.Vector3(), b = new THREE.Vector3();
  const d1 = p1.clone().sub(p0), d2 = q1.clone().sub(q0), r = p0.clone().sub(q0);
  const A = d1.dot(d1), E = d2.dot(d2), F = d2.dot(r);
  let s = 0, t = 0;
  if (A <= 1e-12 && E <= 1e-12) return p0.distanceTo(q0);
  if (A <= 1e-12) t = THREE.MathUtils.clamp(F / E, 0, 1);
  else {
    const C = d1.dot(r);
    if (E <= 1e-12) s = THREE.MathUtils.clamp(-C / A, 0, 1);
    else {
      const B = d1.dot(d2), den = A * E - B * B;
      s = den > 1e-12 ? THREE.MathUtils.clamp((B * F - C * E) / den, 0, 1) : 0;
      t = (B * s + F) / E;
      if (t < 0) { t = 0; s = THREE.MathUtils.clamp(-C / A, 0, 1); } else if (t > 1) { t = 1; s = THREE.MathUtils.clamp((B - C) / A, 0, 1); }
    }
  }
  a.copy(p0).addScaledVector(d1, s); b.copy(q0).addScaledVector(d2, t);
  return a.distanceTo(b);
}
