/**
 * Soft bodies: a model is embedded in a lattice of small cells (an invisible grid fitted to its
 * bounds). Lattice nodes are particles; each cell keeps its edges, face and body diagonals
 * (XPBD distance constraints) and its volume (five tetrahedra per cell). The visible mesh rides
 * on the lattice (each vertex follows the eight corners of its cell, trilinearly), so any
 * imported mesh works without cleanup.
 *
 * "solid" fills the inside of the model with cells (a ball, jelly, a face); "surface" keeps only
 * the cells the surface passes through (pizza, cloth). Painted per-vertex values (stiffness,
 * jiggle, memory) are carried to the nodes. Memory is plasticity: how much of a deformation
 * stays (0 = always springs back).
 */
import type RAPIER from "@dimforge/rapier3d-compat";
import * as THREE from "three";

export type SoftChannel = "stiffness" | "jiggle" | "memory";
export interface SoftParams {
  kind: "solid" | "surface";
  massKg: number;
  /** 0 = jelly … 1 = nearly rigid. */
  stiffness: number;
  /** 0..1: how quickly wobbling dies away. */
  damping: number;
  /** 0..1: how strongly each cell keeps its volume. */
  volume: number;
  friction: number;
  /** 0..1: how much of a dent stays. */
  memory: number;
  /** 0..1: extra wobble (less damping) where painted. */
  jiggle: number;
  /** Cells along the longest side. */
  resolution: number;
}

/** Per-vertex painted values for one mesh, 0..254 = 0..1, 255 = not painted (use the default). */
export type PaintMap = Uint8Array;

export interface Binding { mesh: number; idx: Uint32Array; w: Float32Array }

export interface SoftLattice {
  n: number;
  x: Float64Array; prev: Float64Array; v: Float64Array; w: Float64Array; // positions, previous, velocity, inverse mass
  edges: Uint32Array; rest: Float64Array; alpha: Float64Array; lambda: Float64Array;
  /** Most an edge may stretch or squash (fraction of its length): soft things bend, they don't turn to rubber. */
  limit: Float64Array;
  tets: Uint32Array; restVol: Float64Array; volAlpha: number;
  nodeDamp: Float32Array; nodeMemory: Float32Array;
  radius: number;
  friction: number;
  bindings: Binding[];
  /** Mass-weighted centre and total mass. */
  mass: number;
}

const cornerOffsets = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]] as const;
// Five-tet split of a cube (corner indices as above); mirrored on alternate cells so faces match.
const TETS_A = [[0, 1, 2, 4], [1, 3, 2, 7], [1, 4, 5, 7], [2, 4, 7, 6], [1, 2, 4, 7]];
const TETS_B = [[0, 1, 3, 5], [0, 3, 2, 6], [0, 5, 4, 6], [3, 5, 6, 7], [0, 3, 5, 6]];

/** Meshes of a model in a stable order (the same order in the bake's graph and the display graph). */
export function softMeshes(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry?.getAttribute("position") && !o.userData?.apexHelper && (o.userData?.lodLevel ?? 0) === 0) out.push(m); });
  return out;
}

/** Compliance (XPBD, m/N scaled by node mass) for a stiffness 0..1. */
/** Softness of an edge relative to its nodes' mass for one substep: 0 = very soft … 1 = nearly rigid. */
const complianceFor = (s: number) => Math.pow(10, 2.5 - 5.5 * THREE.MathUtils.clamp(s, 0, 1));

export function buildLattice(root: THREE.Object3D, p: SoftParams, paint: Partial<Record<SoftChannel, (PaintMap | undefined)[]>>): SoftLattice | null {
  root.updateWorldMatrix(true, true);
  const meshes = softMeshes(root);
  const verts: { mesh: number; pos: Float32Array }[] = [];
  const box = new THREE.Box3(); const tmp = new THREE.Vector3();
  meshes.forEach((m, mi) => {
    const pos = m.geometry.getAttribute("position"); const arr = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) { m.getVertexPosition(i, tmp); tmp.applyMatrix4(m.matrixWorld); arr[i * 3] = tmp.x; arr[i * 3 + 1] = tmp.y; arr[i * 3 + 2] = tmp.z; box.expandByPoint(tmp); }
    verts.push({ mesh: mi, pos: arr });
  });
  if (box.isEmpty()) return null;
  const size = box.getSize(new THREE.Vector3()); const longest = Math.max(size.x, size.y, size.z, 1e-6);
  const res = Math.max(2, Math.round(p.resolution));
  const target = longest / res;
  // Cells fit the bounds exactly per axis (so the model's faces sit on node planes).
  const N = [0, 1, 2].map((k) => Math.max(1, Math.round(size.getComponent(k) / target)));
  const H = [0, 1, 2].map((k) => Math.max(size.getComponent(k), 1e-6) / N[k]!);
  const [nx, ny, nz] = N as [number, number, number];
  const cellOf = (x: number, y: number, z: number): [number, number, number] => [
    Math.min(nx - 1, Math.max(0, Math.floor((x - box.min.x) / H[0]!))), Math.min(ny - 1, Math.max(0, Math.floor((y - box.min.y) / H[1]!))), Math.min(nz - 1, Math.max(0, Math.floor((z - box.min.z) / H[2]!)))];
  const cid = (i: number, j: number, k: number) => (k * ny + j) * nx + i;
  const occ = new Uint8Array(nx * ny * nz);
  // Cells the surface passes through: every vertex plus points sampled across every triangle.
  const minH = Math.min(...H);
  meshes.forEach((m, mi) => {
    const pos = verts[mi]!.pos; const index = m.geometry.index; const count = index ? index.count : pos.length / 3;
    for (let v = 0; v < pos.length / 3; v++) occ[cid(...cellOf(pos[v * 3]!, pos[v * 3 + 1]!, pos[v * 3 + 2]!))] = 1;
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), q = new THREE.Vector3();
    for (let t = 0; t + 2 < count; t += 3) {
      const ia = index ? index.getX(t) : t, ib = index ? index.getX(t + 1) : t + 1, ic = index ? index.getX(t + 2) : t + 2;
      a.fromArray(pos, ia * 3); b.fromArray(pos, ib * 3); c.fromArray(pos, ic * 3);
      const steps = Math.min(64, Math.ceil(Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)) / (minH * 0.5)));
      if (steps <= 1) continue;
      for (let u = 0; u <= steps; u++) for (let w = 0; w <= steps - u; w++) {
        const s = u / steps, r = w / steps; q.copy(a).multiplyScalar(1 - s - r).addScaledVector(b, s).addScaledVector(c, r);
        occ[cid(...cellOf(q.x, q.y, q.z))] = 1;
      }
    }
  });
  if (p.kind === "solid") {
    // Flood the outside from the border; whatever isn't reached is inside the model.
    const out = new Uint8Array(occ.length); const stack: number[] = [];
    const push = (i: number, j: number, k: number) => { if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return; const c = cid(i, j, k); if (occ[c] || out[c]) return; out[c] = 1; stack.push(c); };
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) { push(i, j, 0); push(i, j, nz - 1); }
    for (let i = 0; i < nx; i++) for (let k = 0; k < nz; k++) { push(i, 0, k); push(i, ny - 1, k); }
    for (let j = 0; j < ny; j++) for (let k = 0; k < nz; k++) { push(0, j, k); push(nx - 1, j, k); }
    while (stack.length) { const c = stack.pop()!; const i = c % nx, j = Math.floor(c / nx) % ny, k = Math.floor(c / (nx * ny)); push(i + 1, j, k); push(i - 1, j, k); push(i, j + 1, k); push(i, j - 1, k); push(i, j, k + 1); push(i, j, k - 1); }
    for (let c = 0; c < occ.length; c++) if (!out[c]) occ[c] = 1;
  }
  // Nodes at the corners of occupied cells.
  const nodeId = new Map<number, number>(); const xs: number[] = [];
  const nkey = (i: number, j: number, k: number) => (k * (ny + 1) + j) * (nx + 1) + i;
  const node = (i: number, j: number, k: number) => {
    const key = nkey(i, j, k); let id = nodeId.get(key);
    if (id === undefined) { id = xs.length / 3; nodeId.set(key, id); xs.push(box.min.x + i * H[0]!, box.min.y + j * H[1]!, box.min.z + k * H[2]!); }
    return id;
  };
  const edgeSet = new Map<number, [number, number]>(); const tets: number[] = [];
  const cellNodes = new Map<number, number[]>();
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const c = cid(i, j, k); if (!occ[c]) continue;
    const cn = cornerOffsets.map(([a, b, d]) => node(i + a, j + b, k + d)); cellNodes.set(c, cn);
    for (let s = 0; s < 8; s++) for (let t = s + 1; t < 8; t++) { const a = cn[s]!, b = cn[t]!; const key = a < b ? a * 1e7 + b : b * 1e7 + a; if (!edgeSet.has(key)) edgeSet.set(key, [a, b]); }
    for (const tt of (i + j + k) % 2 ? TETS_B : TETS_A) tets.push(...tt.map((q) => cn[q]!));
  }
  const n = xs.length / 3;
  const x = new Float64Array(xs);
  // Painted values carried to the nodes (weighted by the vertices bound to each).
  const bindings: Binding[] = [];
  const acc: Record<SoftChannel, Float32Array> = { stiffness: new Float32Array(n), jiggle: new Float32Array(n), memory: new Float32Array(n) };
  const wsum: Record<SoftChannel, Float32Array> = { stiffness: new Float32Array(n), jiggle: new Float32Array(n), memory: new Float32Array(n) };
  verts.forEach(({ mesh, pos }) => {
    const V = pos.length / 3; const idx = new Uint32Array(V * 8); const w = new Float32Array(V * 8);
    for (let v = 0; v < V; v++) {
      const px = pos[v * 3]!, py = pos[v * 3 + 1]!, pz = pos[v * 3 + 2]!;
      const [i, j, k] = cellOf(px, py, pz); const cn = cellNodes.get(cid(i, j, k))!;
      const fx = (px - box.min.x) / H[0]! - i, fy = (py - box.min.y) / H[1]! - j, fz = (pz - box.min.z) / H[2]! - k;
      for (let s = 0; s < 8; s++) {
        const [a, b, d] = cornerOffsets[s]!; const ww = (a ? fx : 1 - fx) * (b ? fy : 1 - fy) * (d ? fz : 1 - fz);
        idx[v * 8 + s] = cn[s]!; w[v * 8 + s] = ww;
        for (const ch of ["stiffness", "jiggle", "memory"] as SoftChannel[]) {
          const pm = paint[ch]?.[mesh]; const val = pm && v < pm.length ? pm[v]! : 255;
          if (val !== 255) { acc[ch][cn[s]!]! += ww * (val / 254); wsum[ch][cn[s]!]! += ww; }
        }
      }
    }
    bindings.push({ mesh, idx, w });
  });
  const nodeVal = (ch: SoftChannel, def: number) => { const out = new Float32Array(n); for (let i = 0; i < n; i++) out[i] = wsum[ch][i]! > 1e-6 ? acc[ch][i]! / wsum[ch][i]! : def; return out; };
  const stiff = nodeVal("stiffness", p.stiffness), jig = nodeVal("jiggle", p.jiggle), mem = nodeVal("memory", p.memory);
  const E = [...edgeSet.values()]; const edges = new Uint32Array(E.length * 2); const rest = new Float64Array(E.length); const alpha = new Float64Array(E.length); const limit = new Float64Array(E.length);
  const mass = Math.max(1e-4, p.massKg); const invM = n / mass;
  E.forEach(([a, b], e) => {
    edges[e * 2] = a; edges[e * 2 + 1] = b;
    rest[e] = Math.sqrt((x[a * 3]! - x[b * 3]!) ** 2 + (x[a * 3 + 1]! - x[b * 3 + 1]!) ** 2 + (x[a * 3 + 2]! - x[b * 3 + 2]!) ** 2);
    // Stiffness is per unit length so fine and coarse lattices bend alike.
    alpha[e] = complianceFor((stiff[a]! + stiff[b]!) / 2);
    limit[e] = THREE.MathUtils.lerp(0.3, 0.03, (stiff[a]! + stiff[b]!) / 2);
  });
  const T = new Uint32Array(tets); const restVol = new Float64Array(T.length / 4);
  for (let t = 0; t < restVol.length; t++) restVol[t] = tetVolume(x, T[t * 4]!, T[t * 4 + 1]!, T[t * 4 + 2]!, T[t * 4 + 3]!);
  const nodeDamp = new Float32Array(n); for (let i = 0; i < n; i++) nodeDamp[i] = THREE.MathUtils.clamp(p.damping * (1 - 0.9 * jig[i]!), 0, 1);
  return {
    n, x, prev: new Float64Array(x), v: new Float64Array(n * 3), w: new Float64Array(n).fill(invM),
    edges, rest, alpha, limit, lambda: new Float64Array(E.length), tets: T, restVol, volAlpha: complianceFor(p.volume) * 1e-3,
    nodeDamp, nodeMemory: mem, radius: Math.min(...H) * 0.05, friction: p.friction, bindings, mass,
  };
}

function tetVolume(x: Float64Array, a: number, b: number, c: number, d: number): number {
  const ax = x[a * 3]!, ay = x[a * 3 + 1]!, az = x[a * 3 + 2]!;
  const bx = x[b * 3]! - ax, by = x[b * 3 + 1]! - ay, bz = x[b * 3 + 2]! - az;
  const cx = x[c * 3]! - ax, cy = x[c * 3 + 1]! - ay, cz = x[c * 3 + 2]! - az;
  const dx = x[d * 3]! - ax, dy = x[d * 3 + 1]! - ay, dz = x[d * 3 + 2]! - az;
  return (bx * (cy * dz - cz * dy) - by * (cx * dz - cz * dx) + bz * (cx * dy - cy * dx)) / 6;
}

/** Start moving: a straight velocity plus a spin (rad/s about a world axis through the centre). */
export function setVelocity(L: SoftLattice, v: THREE.Vector3, spin: THREE.Vector3): void {
  const c = centre(L); const r = new THREE.Vector3(), out = new THREE.Vector3();
  for (let i = 0; i < L.n; i++) {
    r.set(L.x[i * 3]! - c.x, L.x[i * 3 + 1]! - c.y, L.x[i * 3 + 2]! - c.z);
    out.crossVectors(spin, r).add(v); L.v[i * 3] = out.x; L.v[i * 3 + 1] = out.y; L.v[i * 3 + 2] = out.z;
  }
}

export function centre(L: SoftLattice): THREE.Vector3 {
  const c = new THREE.Vector3(); for (let i = 0; i < L.n; i++) c.x += L.x[i * 3]!, c.y += L.x[i * 3 + 1]!, c.z += L.x[i * 3 + 2]!;
  return c.divideScalar(Math.max(1, L.n));
}

export interface SoftWorld {
  gravity: THREE.Vector3;
  groundY: number | null;
  /** Rapier world for colliders (maps, props, characters, blockers), or null. */
  rapier: { R: typeof RAPIER; world: RAPIER.World } | null;
}

/** Advance one step of `dt` seconds (split into substeps). Also lets other soft bodies push back. */
export function stepSoft(bodies: SoftLattice[], W: SoftWorld, dt: number, substeps = 8): void {
  const h = dt / substeps;
  // Broadphase: only bodies whose bounds touch a collider look for contacts this step.
  const near = bodies.map((L) => {
    if (!W.rapier) return false;
    let mnx = Infinity, mny = Infinity, mnz = Infinity, mxx = -Infinity, mxy = -Infinity, mxz = -Infinity;
    for (let i = 0; i < L.n; i++) { const x = L.x[i * 3]!, y = L.x[i * 3 + 1]!, z = L.x[i * 3 + 2]!; if (x < mnx) mnx = x; if (y < mny) mny = y; if (z < mnz) mnz = z; if (x > mxx) mxx = x; if (y > mxy) mxy = y; if (z > mxz) mxz = z; }
    let speed = 0; for (let i = 0; i < L.v.length; i++) speed = Math.max(speed, Math.abs(L.v[i]!));
    const pad = L.radius * 4 + speed * dt;
    let hit = false;
    W.rapier.world.collidersWithAabbIntersectingAabb({ x: (mnx + mxx) / 2, y: (mny + mxy) / 2, z: (mnz + mxz) / 2 }, { x: (mxx - mnx) / 2 + pad, y: (mxy - mny) / 2 + pad, z: (mxz - mnz) / 2 + pad }, () => { hit = true; return false; });
    return hit;
  });
  for (let s = 0; s < substeps; s++) {
    for (const [bi, L] of bodies.entries()) {
      const { x, prev, v, w, n } = L;
      for (let i = 0; i < n; i++) {
        if (w[i] === 0) continue;
        const d = Math.max(0, 1 - L.nodeDamp[i]! * 6 * h);
        v[i * 3] = (v[i * 3]! + W.gravity.x * h) * d; v[i * 3 + 1] = (v[i * 3 + 1]! + W.gravity.y * h) * d; v[i * 3 + 2] = (v[i * 3 + 2]! + W.gravity.z * h) * d;
        prev[i * 3] = x[i * 3]!; prev[i * 3 + 1] = x[i * 3 + 1]!; prev[i * 3 + 2] = x[i * 3 + 2]!;
        x[i * 3] = x[i * 3]! + v[i * 3]! * h; x[i * 3 + 1] = x[i * 3 + 1]! + v[i * 3 + 1]! * h; x[i * 3 + 2] = x[i * 3 + 2]! + v[i * 3 + 2]! * h;
      }
      L.lambda.fill(0);
      solveEdges(L, h); if (L.restVol.length) solveVolumes(L, h); limitStrain(L);
      collide(L, near[bi] ? W : { ...W, rapier: null });
      for (let i = 0; i < n * 3; i++) v[i] = (x[i]! - prev[i]!) / h;
    }
    if (bodies.length > 1) collideSoftPairs(bodies);
  }
  for (const L of bodies) plastic(L, substeps);
}

function solveEdges(L: SoftLattice, h: number): void {
  const { x, w, edges, rest, alpha, lambda } = L; void h;
  for (let e = 0; e < rest.length; e++) {
    const a = edges[e * 2]!, b = edges[e * 2 + 1]!;
    const dx = x[a * 3]! - x[b * 3]!, dy = x[a * 3 + 1]! - x[b * 3 + 1]!, dz = x[a * 3 + 2]! - x[b * 3 + 2]!;
    const len = Math.sqrt((dx) ** 2 + (dy) ** 2 + (dz) ** 2); if (len < 1e-9) continue;
    const ws = w[a]! + w[b]!; const C = len - rest[e]!; const at = alpha[e]! * ws;
    if (ws === 0) continue;
    const dl = (-C - at * lambda[e]!) / (ws + at); lambda[e] = lambda[e]! + dl;
    const sx = dx / len * dl, sy = dy / len * dl, sz = dz / len * dl;
    x[a * 3] = x[a * 3]! + sx * w[a]!; x[a * 3 + 1] = x[a * 3 + 1]! + sy * w[a]!; x[a * 3 + 2] = x[a * 3 + 2]! + sz * w[a]!;
    x[b * 3] = x[b * 3]! - sx * w[b]!; x[b * 3 + 1] = x[b * 3 + 1]! - sy * w[b]!; x[b * 3 + 2] = x[b * 3 + 2]! - sz * w[b]!;
  }
}

function limitStrain(L: SoftLattice): void {
  const { x, w, edges, rest, limit } = L;
  for (let e = 0; e < rest.length; e++) {
    const a = edges[e * 2]!, b = edges[e * 2 + 1]!;
    const dx = x[a * 3]! - x[b * 3]!, dy = x[a * 3 + 1]! - x[b * 3 + 1]!, dz = x[a * 3 + 2]! - x[b * 3 + 2]!;
    const len = Math.sqrt((dx) ** 2 + (dy) ** 2 + (dz) ** 2); const r0 = rest[e]!; const lo = r0 * (1 - limit[e]!), hi = r0 * (1 + limit[e]!);
    if (len >= lo && len <= hi || len < 1e-9) continue;
    const ws = w[a]! + w[b]!; if (ws === 0) continue;
    const C = len - (len > hi ? hi : lo); const k = C / len / ws;
    x[a * 3] = x[a * 3]! - dx * k * w[a]!; x[a * 3 + 1] = x[a * 3 + 1]! - dy * k * w[a]!; x[a * 3 + 2] = x[a * 3 + 2]! - dz * k * w[a]!;
    x[b * 3] = x[b * 3]! + dx * k * w[b]!; x[b * 3 + 1] = x[b * 3 + 1]! + dy * k * w[b]!; x[b * 3 + 2] = x[b * 3 + 2]! + dz * k * w[b]!;
  }
}

function solveVolumes(L: SoftLattice, h: number): void {
  const { x, w, tets, restVol } = L; void h;
  const g = new Float64Array(12);
  const cross = (o: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number) => { g[o] = (ay * bz - az * by) / 6; g[o + 1] = (az * bx - ax * bz) / 6; g[o + 2] = (ax * by - ay * bx) / 6; };
  for (let t = 0; t < restVol.length; t++) {
    const i0 = tets[t * 4]! * 3, i1 = tets[t * 4 + 1]! * 3, i2 = tets[t * 4 + 2]! * 3, i3 = tets[t * 4 + 3]! * 3;
    const x0 = x[i0]!, y0 = x[i0 + 1]!, z0 = x[i0 + 2]!, x1 = x[i1]!, y1 = x[i1 + 1]!, z1 = x[i1 + 2]!;
    const x2 = x[i2]!, y2 = x[i2 + 1]!, z2 = x[i2 + 2]!, x3 = x[i3]!, y3 = x[i3 + 1]!, z3 = x[i3 + 2]!;
    cross(0, x3 - x1, y3 - y1, z3 - z1, x2 - x1, y2 - y1, z2 - z1);
    cross(3, x2 - x0, y2 - y0, z2 - z0, x3 - x0, y3 - y0, z3 - z0);
    cross(6, x3 - x0, y3 - y0, z3 - z0, x1 - x0, y1 - y0, z1 - z0);
    cross(9, x1 - x0, y1 - y0, z1 - z0, x2 - x0, y2 - y0, z2 - z0);
    const ids = [i0, i1, i2, i3];
    let wsum = 0; for (let k = 0; k < 4; k++) wsum += w[ids[k]! / 3]! * (g[k * 3]! ** 2 + g[k * 3 + 1]! ** 2 + g[k * 3 + 2]! ** 2);
    if (wsum < 1e-20) continue;
    const bx = x1 - x0, by = y1 - y0, bz = z1 - z0, cx = x2 - x0, cy = y2 - y0, cz = z2 - z0, dx = x3 - x0, dy = y3 - y0, dz = z3 - z0;
    const vol = (bx * (cy * dz - cz * dy) - by * (cx * dz - cz * dx) + bz * (cx * dy - cy * dx)) / 6;
    const dl = -(vol - restVol[t]!) / (wsum * (1 + L.volAlpha));
    for (let k = 0; k < 4; k++) { const i = ids[k]!; const s = dl * w[i / 3]!; x[i] = x[i]! + g[k * 3]! * s; x[i + 1] = x[i + 1]! + g[k * 3 + 1]! * s; x[i + 2] = x[i + 2]! + g[k * 3 + 2]! * s; }
  }
}

function collide(L: SoftLattice, W: SoftWorld): void {
  const { x, prev, n, radius, friction } = L;
  const apply = (i: number, nx: number, ny: number, nz: number, depth: number) => {
    x[i * 3] = x[i * 3]! + nx * depth; x[i * 3 + 1] = x[i * 3 + 1]! + ny * depth; x[i * 3 + 2] = x[i * 3 + 2]! + nz * depth;
    // Friction: take away part of the sliding since the last substep.
    const mx = x[i * 3]! - prev[i * 3]!, my = x[i * 3 + 1]! - prev[i * 3 + 1]!, mz = x[i * 3 + 2]! - prev[i * 3 + 2]!;
    const dn = mx * nx + my * ny + mz * nz; const tx = mx - dn * nx, ty = my - dn * ny, tz = mz - dn * nz;
    const tl = Math.sqrt((tx) ** 2 + (ty) ** 2 + (tz) ** 2); if (tl < 1e-12) return;
    const k = Math.min(1, friction * depth / tl);
    x[i * 3] = x[i * 3]! - tx * k; x[i * 3 + 1] = x[i * 3 + 1]! - ty * k; x[i * 3 + 2] = x[i * 3 + 2]! - tz * k;
  };
  if (W.groundY !== null) for (let i = 0; i < n; i++) { const d = W.groundY + radius - x[i * 3 + 1]!; if (d > 0) apply(i, 0, 1, 0, d); }
  if (W.rapier) {
    const { world } = W.rapier; const pt = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < n; i++) {
      pt.x = x[i * 3]!; pt.y = x[i * 3 + 1]!; pt.z = x[i * 3 + 2]!;
      const pr = world.projectPoint(pt, false);
      if (!pr) continue;
      const dx = pr.point.x - pt.x, dy = pr.point.y - pt.y, dz = pr.point.z - pt.z; const dist = Math.sqrt((dx) ** 2 + (dy) ** 2 + (dz) ** 2);
      if (pr.isInside) { if (dist > 1e-9) apply(i, dx / dist, dy / dist, dz / dist, dist + radius); }
      else if (dist < radius && dist > 1e-9) apply(i, -dx / dist, -dy / dist, -dz / dist, radius - dist);
    }
  }
}

/** Memory: edges stretched or squashed past a small yield keep part of it. */
function plastic(L: SoftLattice, rate: number): void {
  const { x, edges, rest, nodeMemory } = L;
  for (let e = 0; e < rest.length; e++) {
    const a = edges[e * 2]!, b = edges[e * 2 + 1]!; const m = (nodeMemory[a]! + nodeMemory[b]!) / 2; if (m <= 0) continue;
    const len = Math.sqrt((x[a * 3]! - x[b * 3]!) ** 2 + (x[a * 3 + 1]! - x[b * 3 + 1]!) ** 2 + (x[a * 3 + 2]! - x[b * 3 + 2]!) ** 2);
    const strain = (len - rest[e]!) / rest[e]!; const yieldS = 0.03 * (1 - m);
    if (Math.abs(strain) > yieldS) rest[e] = rest[e]! + (len - rest[e]! - Math.sign(strain) * yieldS * rest[e]!) * Math.min(1, 0.02 * m * rate);
  }
}

/** Different soft bodies push each other apart (node vs node, coarse). */
function collideSoftPairs(bodies: SoftLattice[]): void {
  const cell = Math.max(...bodies.map((b) => b.radius * 20), 1e-4); const r = cell * 0.5;
  const grid = new Map<string, [number, number][]>();
  const key = (x: number, y: number, z: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  bodies.forEach((L, bi) => { for (let i = 0; i < L.n; i++) { const k = key(L.x[i * 3]!, L.x[i * 3 + 1]!, L.x[i * 3 + 2]!); let a = grid.get(k); if (!a) grid.set(k, (a = [])); a.push([bi, i]); } });
  bodies.forEach((L, bi) => {
    for (let i = 0; i < L.n; i++) {
      const px = L.x[i * 3]!, py = L.x[i * 3 + 1]!, pz = L.x[i * 3 + 2]!; const cx = Math.floor(px / cell), cy = Math.floor(py / cell), cz = Math.floor(pz / cell);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        for (const [bj, j] of grid.get(`${cx + dx},${cy + dy},${cz + dz}`) ?? []) {
          if (bj <= bi) continue; const M = bodies[bj]!;
          const ex = M.x[j * 3]! - px, ey = M.x[j * 3 + 1]! - py, ez = M.x[j * 3 + 2]! - pz; const d = Math.sqrt((ex) ** 2 + (ey) ** 2 + (ez) ** 2);
          if (d >= r || d < 1e-9) continue; const push = (r - d) / 2 / d;
          L.x[i * 3] = L.x[i * 3]! - ex * push; L.x[i * 3 + 1] = L.x[i * 3 + 1]! - ey * push; L.x[i * 3 + 2] = L.x[i * 3 + 2]! - ez * push;
          M.x[j * 3] = M.x[j * 3]! + ex * push; M.x[j * 3 + 1] = M.x[j * 3 + 1]! + ey * push; M.x[j * 3 + 2] = M.x[j * 3 + 2]! + ez * push;
        }
      }
    }
  });
}

/** Deformed vertex positions (world) for one binding from lattice node positions `x`. */
export function deformVertices(b: Binding, x: ArrayLike<number>, out: Float32Array): void {
  const V = b.idx.length / 8;
  for (let v = 0; v < V; v++) {
    let px = 0, py = 0, pz = 0;
    for (let s = 0; s < 8; s++) { const i = b.idx[v * 8 + s]!, w = b.w[v * 8 + s]!; px += x[i * 3]! * w; py += x[i * 3 + 1]! * w; pz += x[i * 3 + 2]! * w; }
    out[v * 3] = px; out[v * 3 + 1] = py; out[v * 3 + 2] = pz;
  }
}
