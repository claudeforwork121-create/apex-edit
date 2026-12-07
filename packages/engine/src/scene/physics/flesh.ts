/**
 * Soft flesh on rigged characters: secondary motion layered on the skinned surface.
 *
 * A few hundred "flesh points" are spread over the skin. Each is pulled back to where the skin
 * is (its anchor) by a spring whose stiffness and damping come from the painted values, so it
 * lags and wobbles when the body moves (inertia from the anchor's acceleration) and is pushed in
 * by anything it touches (other characters' bones, props, maps): a dent that springs back.
 * Neighbouring points share their offsets so a dent is a smooth dimple, not a spike. Every vertex
 * follows its nearest points; the result is a per-vertex offset that the display adds as a
 * blend shape (in bind space, before skinning).
 */
import type RAPIER from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import type { FleshPhysics } from "@apex/contract";
import { softMeshes, type PaintMap } from "./softbody";

export interface FleshBinding { mesh: number; idx: Uint32Array; w: Float32Array }
export interface FleshBody {
  id: string;
  n: number;
  /** Which mesh vertex each point sits on. */
  src: { mesh: number; v: number }[];
  anchor: Float64Array; anchorPrev: Float64Array; anchorVel: Float64Array;
  u: Float64Array; w: Float64Array; // offset from the anchor and its velocity
  k: Float64Array; c: Float64Array; // spring (1/s²) and damping (1/s) per point
  depth: number; radius: number;
  nbr: Uint32Array; nbrStart: Uint32Array;
  bindings: FleshBinding[];
  meshes: THREE.Mesh[];
  /** Colliders that belong to this character itself (never dent its own flesh). */
  own: Set<number>;
}

const tmp = new THREE.Vector3();
const worldVertex = (m: THREE.Mesh, v: number, out: THREE.Vector3) => m.getVertexPosition(v, out).applyMatrix4(m.matrixWorld);

export function buildFlesh(id: string, root: THREE.Object3D, f: FleshPhysics, paint: { stiffness?: (PaintMap | undefined)[]; jiggle?: (PaintMap | undefined)[] }): FleshBody | null {
  root.updateWorldMatrix(true, true);
  const meshes = softMeshes(root).filter((m) => (m as THREE.SkinnedMesh).isSkinnedMesh);
  if (!meshes.length) return null;
  const all = softMeshes(root);
  const box = new THREE.Box3(); for (const m of meshes) { const pos = m.geometry.getAttribute("position"); const step = Math.max(1, Math.floor(pos.count / 3000)); for (let v = 0; v < pos.count; v += step) box.expandByPoint(worldVertex(m, v, tmp)); }
  const diag = box.getSize(new THREE.Vector3()).length(); if (!(diag > 0)) return null;
  // One point per small voxel of the skin (~a few hundred over a body).
  const cell = diag / 60; const pick = new Map<string, { mesh: number; v: number; p: THREE.Vector3 }>();
  const pts: { mesh: number; v: number; p: THREE.Vector3 }[] = [];
  meshes.forEach((m) => {
    const mi = all.indexOf(m); const pos = m.geometry.getAttribute("position");
    for (let v = 0; v < pos.count; v++) {
      const p = worldVertex(m, v, new THREE.Vector3()); const key = `${Math.floor(p.x / cell)},${Math.floor(p.y / cell)},${Math.floor(p.z / cell)}`;
      if (!pick.has(key)) { const e = { mesh: mi, v, p }; pick.set(key, e); pts.push(e); }
    }
  });
  const n = pts.length; if (!n) return null;
  const val = (ch: "stiffness" | "jiggle", def: number, mesh: number, v: number) => { const pm = paint[ch]?.[mesh]; const x = pm && v < pm.length ? pm[v]! : 255; return x === 255 ? def : x / 254; };
  const k = new Float64Array(n), c = new Float64Array(n);
  pts.forEach((p, i) => {
    const s = val("stiffness", f.stiffness, p.mesh, p.v), j = val("jiggle", f.jiggle, p.mesh, p.v);
    const hz = THREE.MathUtils.lerp(2.5, 16, s); const om = 2 * Math.PI * hz; const zeta = THREE.MathUtils.lerp(0.9, 0.07, j);
    k[i] = om * om; c[i] = 2 * zeta * om;
  });
  // Neighbours within two cells share their offsets.
  const grid = new Map<string, number[]>(); const gk = (p: THREE.Vector3) => `${Math.floor(p.x / (cell * 2))},${Math.floor(p.y / (cell * 2))},${Math.floor(p.z / (cell * 2))}`;
  pts.forEach((p, i) => { const key = gk(p.p); let a = grid.get(key); if (!a) grid.set(key, (a = [])); a.push(i); });
  const near = (p: THREE.Vector3, r: number) => {
    const out: number[] = []; const g = cell * 2; const cx = Math.floor(p.x / g), cy = Math.floor(p.y / g), cz = Math.floor(p.z / g);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) for (const j of grid.get(`${cx + dx},${cy + dy},${cz + dz}`) ?? []) if (pts[j]!.p.distanceTo(p) < r) out.push(j);
    return out;
  };
  const nl: number[] = []; const ns = new Uint32Array(n + 1);
  pts.forEach((p, i) => { ns[i] = nl.length; for (const j of near(p.p, cell * 2)) if (j !== i) nl.push(j); }); ns[n] = nl.length;
  // Every skinned vertex follows its nearest points (up to four, by inverse distance).
  const bindings: FleshBinding[] = [];
  meshes.forEach((m) => {
    const mi = all.indexOf(m); const pos = m.geometry.getAttribute("position"); const idx = new Uint32Array(pos.count * 4); const w = new Float32Array(pos.count * 4);
    for (let v = 0; v < pos.count; v++) {
      const p = worldVertex(m, v, tmp); let cand = near(p, cell * 2); if (!cand.length) cand = near(p, cell * 4);
      const best = cand.map((j) => ({ j, d: pts[j]!.p.distanceTo(p) })).sort((a, b) => a.d - b.d).slice(0, 4);
      let sum = 0; best.forEach((b) => { sum += 1 / (b.d + cell * 0.25); });
      best.forEach((b, s) => { idx[v * 4 + s] = b.j; w[v * 4 + s] = (1 / (b.d + cell * 0.25)) / sum; });
    }
    bindings.push({ mesh: mi, idx, w });
  });
  const anchor = new Float64Array(n * 3); pts.forEach((p, i) => { anchor[i * 3] = p.p.x; anchor[i * 3 + 1] = p.p.y; anchor[i * 3 + 2] = p.p.z; });
  return {
    id, n, src: pts.map((p) => ({ mesh: p.mesh, v: p.v })), anchor, anchorPrev: new Float64Array(anchor), anchorVel: new Float64Array(n * 3),
    u: new Float64Array(n * 3), w: new Float64Array(n * 3), k, c, depth: Math.max(0.001, f.depth), radius: cell * 0.6,
    nbr: new Uint32Array(nl), nbrStart: ns, bindings, meshes: all, own: new Set(),
  };
}

/** Read where the skin is now (after the scene was evaluated at this step). */
export function updateAnchors(b: FleshBody, dt: number, first = false): Float64Array {
  const acc = new Float64Array(b.n * 3);
  for (let i = 0; i < b.n; i++) {
    const s = b.src[i]!; worldVertex(b.meshes[s.mesh]!, s.v, tmp);
    const vx = (tmp.x - b.anchor[i * 3]!) / dt, vy = (tmp.y - b.anchor[i * 3 + 1]!) / dt, vz = (tmp.z - b.anchor[i * 3 + 2]!) / dt;
    if (!first) { acc[i * 3] = (vx - b.anchorVel[i * 3]!) / dt; acc[i * 3 + 1] = (vy - b.anchorVel[i * 3 + 1]!) / dt; acc[i * 3 + 2] = (vz - b.anchorVel[i * 3 + 2]!) / dt; }
    b.anchorVel[i * 3] = first ? 0 : vx; b.anchorVel[i * 3 + 1] = first ? 0 : vy; b.anchorVel[i * 3 + 2] = first ? 0 : vz;
    b.anchor[i * 3] = tmp.x; b.anchor[i * 3 + 1] = tmp.y; b.anchor[i * 3 + 2] = tmp.z;
  }
  return acc;
}

/** One step: springs back to the skin, inertia from the skin's motion, contacts, smoothing. */
export function stepFlesh(b: FleshBody, acc: Float64Array, dt: number, rapier: { R: typeof RAPIER; world: RAPIER.World } | null): void {
  const { n, u, w, k, c, depth } = b;
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) {
    const j = i * 3 + a;
    // In the skin's frame: spring + damper, minus the skin's own acceleration (the flesh lags).
    const f = -k[i]! * u[j]! - c[i]! * w[j]! - Math.max(-200, Math.min(200, acc[j]!));
    w[j] = w[j]! + f * dt; u[j] = u[j]! + w[j]! * dt;
  }
  // Share offsets with neighbours (a dent is a dimple), then keep within the depth limit.
  const sm = new Float64Array(u);
  for (let i = 0; i < n; i++) {
    const s0 = b.nbrStart[i]!, s1 = b.nbrStart[i + 1]!; if (s1 === s0) continue;
    let ax = 0, ay = 0, az = 0; for (let q = s0; q < s1; q++) { const j = b.nbr[q]!; ax += u[j * 3]!; ay += u[j * 3 + 1]!; az += u[j * 3 + 2]!; }
    const m = s1 - s0; sm[i * 3] = u[i * 3]! * 0.7 + ax / m * 0.3; sm[i * 3 + 1] = u[i * 3 + 1]! * 0.7 + ay / m * 0.3; sm[i * 3 + 2] = u[i * 3 + 2]! * 0.7 + az / m * 0.3;
  }
  for (let i = 0; i < n; i++) {
    let x = sm[i * 3]!, y = sm[i * 3 + 1]!, z = sm[i * 3 + 2]!; const L = Math.sqrt((x) ** 2 + (y) ** 2 + (z) ** 2);
    if (L > depth) { const s = depth / L; x *= s; y *= s; z *= s; }
    u[i * 3] = x; u[i * 3 + 1] = y; u[i * 3 + 2] = z;
  }
  // Contacts last, so whatever touches the skin is honoured this step. Only moving things dent flesh
  // (fists, props, other characters); the floor and level geometry it stands on don't.
  if (rapier) {
    const { world } = rapier; const pt = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < n; i++) {
      pt.x = b.anchor[i * 3]! + u[i * 3]!; pt.y = b.anchor[i * 3 + 1]! + u[i * 3 + 1]!; pt.z = b.anchor[i * 3 + 2]! + u[i * 3 + 2]!;
      const pr = world.projectPoint(pt, false, undefined, undefined, undefined, undefined, (col) => !b.own.has(col.handle) && !col.parent()?.isFixed());
      if (!pr) continue;
      // Each point stands for a patch of skin `radius` across: anything within that of it pushes it
      // (inside: out to the surface plus the margin; just outside: out to the margin). That's the dent.
      const dx = pr.point.x - pt.x, dy = pr.point.y - pt.y, dz = pr.point.z - pt.z; const d = Math.sqrt((dx) ** 2 + (dy) ** 2 + (dz) ** 2);
      if ((!pr.isInside && d >= b.radius) || d < 1e-9) continue;
      const sgn = pr.isInside ? 1 : -1; const nx = sgn * dx / d, ny = sgn * dy / d, nz = sgn * dz / d; const move = pr.isInside ? d + b.radius : b.radius - d;
      u[i * 3] = u[i * 3]! + nx * move; u[i * 3 + 1] = u[i * 3 + 1]! + ny * move; u[i * 3 + 2] = u[i * 3 + 2]! + nz * move;
      const vn = w[i * 3]! * nx + w[i * 3 + 1]! * ny + w[i * 3 + 2]! * nz;
      if (vn < 0) { w[i * 3] = w[i * 3]! - vn * nx; w[i * 3 + 1] = w[i * 3 + 1]! - vn * ny; w[i * 3 + 2] = w[i * 3 + 2]! - vn * nz; }
      // No deeper than the flesh is thick: past that it's bone (the hitting thing overlaps instead).
      const L = Math.sqrt(u[i * 3]! ** 2 + u[i * 3 + 1]! ** 2 + u[i * 3 + 2]! ** 2);
      if (L > depth) { const k = depth / L; u[i * 3] = u[i * 3]! * k; u[i * 3 + 1] = u[i * 3 + 1]! * k; u[i * 3 + 2] = u[i * 3 + 2]! * k; }
    }
  }
}

/** World-space offset of every vertex of one mesh from the points' offsets `u`. */
export function fleshOffsets(bind: FleshBinding, u: ArrayLike<number>, out: Float32Array): void {
  const V = bind.idx.length / 4;
  for (let v = 0; v < V; v++) {
    let x = 0, y = 0, z = 0;
    for (let s = 0; s < 4; s++) { const j = bind.idx[v * 4 + s]!, ww = bind.w[v * 4 + s]!; x += u[j * 3]! * ww; y += u[j * 3 + 1]! * ww; z += u[j * 3 + 2]! * ww; }
    out[v * 3] = x; out[v * 3 + 1] = y; out[v * 3 + 2] = z;
  }
}

/**
 * World offsets → blend-shape deltas in the skinned mesh's bind space (so the GPU skinning
 * carries them): delta = (skin linear part)⁻¹ · (mesh world linear part)⁻¹ · offset.
 */
export function toBindSpace(mesh: THREE.SkinnedMesh, world: Float32Array, out: Float32Array): void {
  const geo = mesh.geometry; const si = geo.getAttribute("skinIndex"), sw = geo.getAttribute("skinWeight");
  const bones = mesh.skeleton.bones, inv = mesh.skeleton.boneInverses;
  mesh.updateWorldMatrix(true, false);
  const toLocal = new THREE.Matrix3().setFromMatrix4(mesh.matrixWorld).invert();
  const boneM = bones.map((b, i) => new THREE.Matrix4().multiplyMatrices(b.matrixWorld, inv[i]!));
  const bindM = mesh.bindMatrix, bindInv = mesh.bindMatrixInverse;
  const m = new THREE.Matrix4(), acc = new THREE.Matrix4(), l3 = new THREE.Matrix3(), d = new THREE.Vector3();
  for (let v = 0; v < world.length / 3; v++) {
    d.set(world[v * 3]!, world[v * 3 + 1]!, world[v * 3 + 2]!);
    if (d.lengthSq() < 1e-14) { out[v * 3] = 0; out[v * 3 + 1] = 0; out[v * 3 + 2] = 0; continue; }
    acc.set(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    for (let s = 0; s < 4; s++) { const wt = sw.getComponent(v, s); if (wt === 0) continue; const bm = boneM[si.getComponent(v, s)]; if (!bm) continue; for (let e = 0; e < 16; e++) acc.elements[e] = acc.elements[e]! + bm.elements[e]! * wt; }
    m.multiplyMatrices(bindInv, acc).multiply(bindM);
    l3.setFromMatrix4(m); if (Math.abs(l3.determinant()) < 1e-12) { out[v * 3] = 0; out[v * 3 + 1] = 0; out[v * 3 + 2] = 0; continue; }
    d.applyMatrix3(toLocal).applyMatrix3(l3.invert());
    out[v * 3] = d.x; out[v * 3 + 1] = d.y; out[v * 3 + 2] = d.z;
  }
}
