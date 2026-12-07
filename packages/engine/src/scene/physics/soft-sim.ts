/**
 * Soft bodies inside the physics bake: built at the bake's start time from each model as it is
 * posed then, following its keyframes until its start time (or the first hit), then simulated
 * against the ground, maps, props, characters and every other model.
 */
import * as THREE from "three";
import { decodePaint, FLICKS_PER_SECOND, type Flicks, type Id, type ModelObject, type ScenePhysicsEvent, type SoftPaintChannel } from "@apex/contract";
import { buildLattice, setVelocity, softMeshes, type Binding, type PaintMap, type SoftLattice } from "./softbody";
import type { SimGraph } from "./simulate";

export interface SoftTrack { start: Flicks; n: number; data: Float32Array; bindings: Binding[] }

export interface SoftEntity {
  id: Id; L: SoftLattice; start: Flicks; node: THREE.Object3D; dynamic: boolean;
  /** Lattice at the bake start, in the node's space (to follow keyframes before the start). */
  local: Float64Array;
}

export function paintMaps(m: ModelObject, root: THREE.Object3D): Partial<Record<SoftPaintChannel, (PaintMap | undefined)[]>> {
  const out: Partial<Record<SoftPaintChannel, (PaintMap | undefined)[]>> = {};
  const meshes = softMeshes(root);
  for (const [ch, byMesh] of Object.entries(m.softBody?.paint ?? {}) as [SoftPaintChannel, Record<string, string>][]) {
    out[ch] = meshes.map((mesh, i) => (byMesh[String(i)] ? decodePaint(byMesh[String(i)]!, mesh.geometry.getAttribute("position").count) : undefined));
  }
  return out;
}

export function buildSoftEntities(objs: ModelObject[], graph: SimGraph, prevNode: Map<Id, THREE.Matrix4>, dtPrev: number, t0: Flicks, firstHit: (id: Id) => number, warnings: string[]): SoftEntity[] {
  const out: SoftEntity[] = [];
  for (const m of objs) {
    const sb = m.softBody!; const root = graph.modelRootOf(m.id), node = graph.objectNode(m.id);
    if (!root || !node) { warnings.push(`${m.name}: model not loaded`); continue; }
    let skinned = false; root.traverse((o) => { if ((o as THREE.SkinnedMesh).isSkinnedMesh) skinned = true; });
    if (skinned) { warnings.push(`${m.name}: rigged characters use soft flesh, not a soft body`); continue; }
    const L = buildLattice(root, { kind: sb.kind, massKg: sb.massKg, stiffness: sb.stiffness, damping: sb.damping, volume: sb.volume, friction: sb.friction, memory: sb.memory, jiggle: sb.jiggle, resolution: sb.resolution }, paintMaps(m, root));
    if (!L) { warnings.push(`${m.name}: no surface to make soft`); continue; }
    node.updateWorldMatrix(true, false);
    const inv = node.matrixWorld.clone().invert(); const local = new Float64Array(L.x.length); const p = new THREE.Vector3();
    for (let i = 0; i < L.n; i++) { p.fromArray(L.x, i * 3).applyMatrix4(inv); local[i * 3] = p.x; local[i * 3 + 1] = p.y; local[i * 3 + 2] = p.z; }
    const start = Math.min(sb.start, firstHit(m.id));
    const e: SoftEntity = { id: m.id, L, start, node, dynamic: false, local };
    if (start <= t0) {
      e.dynamic = true;
      // Velocity from the keyframes (node motion over the last sample), plus any throw.
      const before = prevNode.get(m.id);
      const v = new THREE.Vector3(); if (before && dtPrev > 0) v.setFromMatrixPosition(node.matrixWorld).sub(new THREE.Vector3().setFromMatrixPosition(before)).divideScalar(dtPrev);
      throwIt(e, v, m);
    }
    out.push(e);
  }
  return out;
}

function throwIt(e: SoftEntity, keyVel: THREE.Vector3, m: ModelObject): void {
  const sb = m.softBody!;
  const v = keyVel.clone().add(new THREE.Vector3(...(sb.velocity ?? [0, 0, 0])));
  setVelocity(e.L, v, new THREE.Vector3(...(sb.spin ?? [0, 0, 0])));
}

/** Before its start, a soft body moves with its keyframes; at its start it lets go. */
export function driveSoft(e: SoftEntity, t: Flicks, m: ModelObject, dt: number): void {
  if (e.dynamic) return;
  e.node.updateWorldMatrix(true, false);
  const M = e.node.matrixWorld; const p = new THREE.Vector3(); const { x, prev } = e.L;
  for (let i = 0; i < e.L.n; i++) {
    p.set(e.local[i * 3]!, e.local[i * 3 + 1]!, e.local[i * 3 + 2]!).applyMatrix4(M);
    prev[i * 3] = x[i * 3]!; prev[i * 3 + 1] = x[i * 3 + 1]!; prev[i * 3 + 2] = x[i * 3 + 2]!;
    x[i * 3] = p.x; x[i * 3 + 1] = p.y; x[i * 3 + 2] = p.z;
  }
  if (t >= e.start) {
    e.dynamic = true;
    for (let i = 0; i < e.L.n * 3; i++) e.L.v[i] = (x[i]! - prev[i]!) / dt;
    const avg = new THREE.Vector3(); for (let i = 0; i < e.L.n; i++) avg.x += e.L.v[i * 3]!, avg.y += e.L.v[i * 3 + 1]!, avg.z += e.L.v[i * 3 + 2]!;
    avg.divideScalar(Math.max(1, e.L.n));
    // Keep the keyframed motion, add the throw.
    const keep = new Float64Array(e.L.v); throwIt(e, new THREE.Vector3(), m);
    for (let i = 0; i < e.L.v.length; i++) e.L.v[i] = e.L.v[i]! + keep[i]!;
  }
}

/** A hit on a soft body: nodes near the hit point get pushed (falling off with distance). */
export function hitSoft(e: SoftEntity, ev: ScenePhysicsEvent, unit: number): void {
  const L = e.L; if (!e.dynamic) { e.dynamic = true; }
  const dir = new THREE.Vector3(...(ev.direction ?? [0, 0, -1])); if (dir.lengthSq() < 1e-12) dir.set(0, 0, -1); dir.normalize();
  let c = new THREE.Vector3(); for (let i = 0; i < L.n; i++) c.add(new THREE.Vector3(L.x[i * 3]!, L.x[i * 3 + 1]!, L.x[i * 3 + 2]!)); c.divideScalar(Math.max(1, L.n));
  if (ev.position) c = new THREE.Vector3(...ev.position);
  let size = 0; for (let i = 0; i < L.n; i++) size = Math.max(size, c.distanceTo(new THREE.Vector3(L.x[i * 3]!, L.x[i * 3 + 1]!, L.x[i * 3 + 2]!)));
  const R = Math.max(1e-4, size * 0.35); const weights = new Float64Array(L.n); let wsum = 0;
  for (let i = 0; i < L.n; i++) { const d = c.distanceTo(new THREE.Vector3(L.x[i * 3]!, L.x[i * 3 + 1]!, L.x[i * 3 + 2]!)); const w = Math.exp(-((d / R) ** 2)); weights[i] = w; wsum += w; }
  // Impulse J (N·s) spread over the nodes near the hit by weight: Δv_i = J·w_i / (m_i·Σw).
  const J = ev.magnitude / unit; const mi = L.mass / L.n;
  for (let i = 0; i < L.n; i++) { const dv = J * weights[i]! / (mi * wsum); L.v[i * 3] = L.v[i * 3]! + dir.x * dv; L.v[i * 3 + 1] = L.v[i * 3 + 1]! + dir.y * dv; L.v[i * 3 + 2] = L.v[i * 3 + 2]! + dir.z * dv; }
}

export const secondsOf = (t: Flicks) => t / FLICKS_PER_SECOND;
