/**
 * Spring chains: loose bone chains (hair, ponytails, straps, tails) simulated as Verlet particles,
 * one per joint. The chain's first joint rides on its (animated) parent; each segment keeps its
 * length, is pulled back toward its modelled direction (stiffness), sags with gravity (droop),
 * loses speed (damping), and is pushed out of the body's own capsules (head, neck, back) and any
 * other collider. The result is bone rotations, baked per sample like a ragdoll.
 */
import type RAPIER from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import type { SpringChain } from "@apex/contract";

const isBone = (o: THREE.Object3D | null | undefined): o is THREE.Bone => !!o && (o as THREE.Bone).isBone;

/** Bone names that usually hang loose. */
const LOOSE = /(hair|pony|braid|bang|fringe|tail|strap|cloth|skirt|cape|scarf|tie|tassel|earring|ear_?ring|antenna|chain|rope|ribbon|bust|breast|jiggle|spring|dangle|phys)/i;

/** Roots of loose chains in a skeleton (a matching bone whose parent doesn't match), longest first. */
export function findLooseChains(root: THREE.Object3D): string[] {
  const out: { name: string; len: number }[] = [];
  root.traverse((o) => {
    if (!isBone(o) || !LOOSE.test(o.name) || (isBone(o.parent) && LOOSE.test(o.parent.name))) return;
    let len = 0; let b: THREE.Bone | null = o; while (b) { len++; b = longestKid(b); }
    if (len >= 2) out.push({ name: o.name, len });
  });
  return out.sort((a, b) => b.len - a.len).map((x) => x.name);
}

function longestKid(b: THREE.Bone): THREE.Bone | null {
  let best: THREE.Bone | null = null, L = -1;
  for (const k of b.children) if (isBone(k)) { let n = 0; let x: THREE.Bone | null = k; while (x) { n++; x = longestKidShallow(x); } if (n > L) { L = n; best = k; } }
  return best;
}
const longestKidShallow = (b: THREE.Bone): THREE.Bone | null => { let best: THREE.Bone | null = null, L = -1; for (const k of b.children) if (isBone(k) && k.position.length() > L) { L = k.position.length(); best = k; } return best; };

export interface SpringSim {
  id: string; chain: SpringChain;
  bones: THREE.Bone[]; // chain bones, root first (the last one's tip is a virtual end)
  n: number; x: Float64Array; prev: Float64Array; len: Float64Array;
  /** Each bone's direction to its child at rest, in its parent's space (the modelled shape). */
  restDir: THREE.Vector3[];
  radius: number;
  own: Set<number>;
  /** The last bone's direction to its (virtual) tip, in its own space. */
  tipLocal: THREE.Vector3;
}

const wp = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3());

export function buildSpring(id: string, root: THREE.Object3D, c: SpringChain): SpringSim | null {
  root.updateWorldMatrix(true, true);
  let b = root.getObjectByName(c.root) as THREE.Bone | undefined; if (!isBone(b)) return null;
  const bones: THREE.Bone[] = []; let x: THREE.Bone | null = b; while (x) { bones.push(x); x = longestKid(x); }
  if (bones.length < 2) return null;
  // Joints: every bone's head, plus a virtual tip past the last bone (same length as the one before).
  const pts = bones.map(wp); const last = bones.length - 1;
  pts.push(pts[last]!.clone().add(pts[last]!.clone().sub(pts[last - 1]!)));
  const n = pts.length; const xs = new Float64Array(n * 3); pts.forEach((p, i) => { xs[i * 3] = p.x; xs[i * 3 + 1] = p.y; xs[i * 3 + 2] = p.z; });
  const len = new Float64Array(n - 1); for (let i = 0; i < n - 1; i++) len[i] = pts[i]!.distanceTo(pts[i + 1]!);
  const restDir = bones.map((bn, i) => { const d = pts[i + 1]!.clone().sub(pts[i]!).normalize(); const pq = bn.parent!.getWorldQuaternion(new THREE.Quaternion()).invert(); return d.applyQuaternion(pq); });
  const avg = len.reduce((a, v) => a + v, 0) / len.length;
  const lb = bones[last]!; const tipLocal = lb.position.clone().applyQuaternion(lb.quaternion.clone().invert()).normalize();
  return { id, chain: c, bones, n, x: xs, prev: new Float64Array(xs), len, restDir, radius: c.radius ?? Math.max(0.005, avg * 0.25), own: new Set(), tipLocal };
}

/** Colliders the chain already touches as modelled (hair on the scalp) are left out, so it doesn't pop. */
export function ignoreStartingContacts(s: SpringSim, world: RAPIER.World): void {
  for (let i = 1; i < s.n; i++) {
    const pt = { x: s.x[i * 3]!, y: s.x[i * 3 + 1]!, z: s.x[i * 3 + 2]! };
    world.intersectionsWithPoint(pt, (c) => { s.own.add(c.handle); return true; });
    const pr = world.projectPoint(pt, false, undefined, undefined, undefined, undefined, (c) => !s.own.has(c.handle));
    if (pr && !pr.isInside && Math.sqrt((pr.point.x - pt.x) ** 2 + (pr.point.y - pt.y) ** 2 + (pr.point.z - pt.z) ** 2) < s.radius) s.own.add(pr.collider.handle);
  }
}

/** One step. The root joint follows its animated bone; the rest swing. */
export function stepSpring(s: SpringSim, gravity: THREE.Vector3, dt: number, rapier: { world: RAPIER.World } | null): void {
  const { x, prev, n, len, chain: c } = s;
  // Root joint pinned to where the animation puts it.
  const r = wp(s.bones[0]!); prev[0] = x[0]!; prev[1] = x[1]!; prev[2] = x[2]!; x[0] = r.x; x[1] = r.y; x[2] = r.z;
  const keep = 1 - THREE.MathUtils.lerp(0.002, 0.12, THREE.MathUtils.clamp(c.damping, 0, 1));
  const g = gravity.clone().multiplyScalar(THREE.MathUtils.clamp(c.droop, 0, 1));
  for (let i = 1; i < n; i++) for (let a = 0; a < 3; a++) {
    const j = i * 3 + a; const v = (x[j]! - prev[j]!) * keep; prev[j] = x[j]!; x[j] = x[j]! + v + g.getComponent(a) * dt * dt;
  }
  // Pull each segment toward its modelled direction (in its parent bone's current frame).
  // Stiffness as a natural frequency (0.3–6 Hz): a positional pull of (ω·dt)² per step.
  const om = 2 * Math.PI * THREE.MathUtils.lerp(0.3, 6, THREE.MathUtils.clamp(c.stiffness, 0, 1)); const k = Math.min(0.5, (om * dt) ** 2);
  const parentQ = new THREE.Quaternion();
  for (let i = 0; i < n - 1; i++) {
    if (k <= 0) break;
    // Frame: the chain's parent for the first bone, otherwise the simulated direction of the bone above.
    let want: THREE.Vector3;
    if (i === 0) { s.bones[0]!.parent!.getWorldQuaternion(parentQ); want = s.restDir[0]!.clone().applyQuaternion(parentQ); }
    else {
      const up = new THREE.Vector3(x[i * 3]! - x[(i - 1) * 3]!, x[i * 3 + 1]! - x[(i - 1) * 3 + 1]!, x[i * 3 + 2]! - x[(i - 1) * 3 + 2]!).normalize();
      const restUp = s.restDir[i - 1]!; const restMe = s.restDir[Math.min(i, s.restDir.length - 1)]!;
      // The bend between consecutive bones at rest, applied to the bone above's current direction.
      want = restMe.clone().applyQuaternion(new THREE.Quaternion().setFromUnitVectors(restUp, up));
      if (i >= s.restDir.length) want = up;
    }
    const tx = x[i * 3]! + want.x * len[i]!, ty = x[i * 3 + 1]! + want.y * len[i]!, tz = x[i * 3 + 2]! + want.z * len[i]!;
    const j = (i + 1) * 3; x[j] = x[j]! + (tx - x[j]!) * k; x[j + 1] = x[j + 1]! + (ty - x[j + 1]!) * k; x[j + 2] = x[j + 2]! + (tz - x[j + 2]!) * k;
  }
  for (let it = 0; it < 4; it++) {
    // Lengths (the root never moves).
    for (let i = 0; i < n - 1; i++) {
      const a = i * 3, b = (i + 1) * 3; const dx = x[b]! - x[a]!, dy = x[b + 1]! - x[a + 1]!, dz = x[b + 2]! - x[a + 2]!; const d = Math.sqrt((dx) ** 2 + (dy) ** 2 + (dz) ** 2); if (d < 1e-9) continue;
      const diff = (d - len[i]!) / d; const wa = i === 0 ? 0 : 0.5, wb = i === 0 ? 1 : 0.5;
      x[a] = x[a]! + dx * diff * wa; x[a + 1] = x[a + 1]! + dy * diff * wa; x[a + 2] = x[a + 2]! + dz * diff * wa;
      x[b] = x[b]! - dx * diff * wb; x[b + 1] = x[b + 1]! - dy * diff * wb; x[b + 2] = x[b + 2]! - dz * diff * wb;
    }
    // Collisions: out of the body and anything else (not the chain's own bones).
    if (rapier) for (let i = 1; i < n; i++) {
      const pt = { x: x[i * 3]!, y: x[i * 3 + 1]!, z: x[i * 3 + 2]! };
      const pr = rapier.world.projectPoint(pt, false, undefined, undefined, undefined, undefined, (col) => !s.own.has(col.handle));
      if (!pr) continue;
      const dx = pr.point.x - pt.x, dy = pr.point.y - pt.y, dz = pr.point.z - pt.z; const d = Math.sqrt((dx) ** 2 + (dy) ** 2 + (dz) ** 2);
      if ((!pr.isInside && d >= s.radius) || d < 1e-9) continue;
      const sgn = pr.isInside ? 1 : -1; const move = pr.isInside ? d + s.radius : s.radius - d;
      x[i * 3] = x[i * 3]! + sgn * dx / d * move; x[i * 3 + 1] = x[i * 3 + 1]! + sgn * dy / d * move; x[i * 3 + 2] = x[i * 3 + 2]! + sgn * dz / d * move;
    }
  }
}

/** Turn the bones so each points at its simulated child joint; returns local rotations (x,y,z,w per bone). */
export function springRotations(s: SpringSim, out: Float32Array, offset: number): void {
  const pq = new THREE.Quaternion(), wq = new THREE.Quaternion();
  for (let i = 0; i < s.bones.length; i++) {
    const b = s.bones[i]!; b.parent!.updateWorldMatrix(true, false); b.parent!.getWorldQuaternion(pq);
    const want = new THREE.Vector3(s.x[(i + 1) * 3]! - s.x[i * 3]!, s.x[(i + 1) * 3 + 1]! - s.x[i * 3 + 1]!, s.x[(i + 1) * 3 + 2]! - s.x[i * 3 + 2]!).normalize();
    // Current direction to the child at the bone's animated rotation, turned onto the simulated one.
    b.updateWorldMatrix(false, false); b.getWorldQuaternion(wq);
    const kid = s.bones[i + 1]; const local = kid ? kid.position.clone().normalize() : s.tipLocal.clone();
    const cur = local.applyQuaternion(wq);
    const turn = new THREE.Quaternion().setFromUnitVectors(cur, want);
    const q = pq.clone().invert().multiply(turn.multiply(wq));
    b.quaternion.copy(q); b.updateMatrixWorld(true);
    out[offset + i * 4] = q.x; out[offset + i * 4 + 1] = q.y; out[offset + i * 4 + 2] = q.z; out[offset + i * 4 + 3] = q.w;
  }
}
