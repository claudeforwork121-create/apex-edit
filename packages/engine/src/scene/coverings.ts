/**
 * Face coverings on characters. Hard gear (helmets, visors, metal) must stay rigid while the
 * face underneath talks; soft gear (balaclavas, ski masks, scarves) must deform with the face.
 *
 * - Rigid meshes ignore blend shapes, and any skin weights on jaw/lip/cheek bones are moved to
 *   the nearest non-face ancestor (the head), so the jaw can't drag the helmet.
 * - Soft meshes without blend shapes get the face's blend shapes transferred: each vertex takes
 *   the inverse-distance blend of the nearest face vertices' deltas, fading out with distance,
 *   so the fabric over the mouth opens with the mouth and the fabric on the crown stays put.
 */
import * as THREE from "three";
import { coveringByName } from "@apex/contract";

const FACE_BONE = /(jaw|lip|mouth|tongue|teeth|tooth|cheek|brow|nose|chin|eyelid|lid_|smile|squint)/i;

export type CoveringKind = "rigid" | "soft";

/** Material-aware default: metallic surfaces are rigid even when the name says nothing. */
function classify(mesh: THREE.Mesh, overrides: Record<string, CoveringKind> | undefined): CoveringKind | null {
  const o = overrides?.[mesh.name] ?? (mesh.parent ? overrides?.[mesh.parent.name] : undefined);
  if (o) return o;
  const byName = coveringByName(mesh.name) ?? (mesh.parent ? coveringByName(mesh.parent.name) : null);
  const mats = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) as THREE.MeshStandardMaterial[];
  const byMat = mats.map((m) => (m?.name ? coveringByName(m.name) : null)).find((x) => x) ?? null;
  if (byName ?? byMat) return (byName ?? byMat)!;
  if (mats.some((m) => (m?.metalness ?? 0) >= 0.6)) return "rigid";
  return null;
}

export interface CoveringReport { rigid: string[]; soft: string[]; transferred: Record<string, number> }

export function prepareCoverings(root: THREE.Object3D, overrides?: Record<string, CoveringKind>): CoveringReport {
  const report: CoveringReport = { rigid: [], soft: [], transferred: {} };
  root.updateMatrixWorld(true);
  const meshes: THREE.Mesh[] = [];
  root.traverse((c) => { if ((c as THREE.Mesh).isMesh) meshes.push(c as THREE.Mesh); });
  // The face: meshes with blend shapes (the largest set wins as the transfer source).
  const faces = meshes.filter((m) => m.morphTargetDictionary && Object.keys(m.morphTargetDictionary).length && m.geometry.morphAttributes.position?.length);
  for (const mesh of meshes) {
    const kind = classify(mesh, overrides);
    if (!kind) continue;
    if (kind === "rigid") {
      mesh.userData.apexRigid = true; report.rigid.push(mesh.name);
      if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) rigidify(mesh as THREE.SkinnedMesh);
      continue;
    }
    report.soft.push(mesh.name);
    if (faces.includes(mesh)) continue; // already has its own blend shapes
    const src = faces.filter((f) => f !== mesh);
    if (!src.length) continue;
    const n = transferMorphs(src, mesh);
    if (n) report.transferred[mesh.name] = n;
  }
  return report;
}

/** Move skin weights off face bones onto their nearest non-face ancestor. */
function rigidify(mesh: THREE.SkinnedMesh): void {
  const bones = mesh.skeleton?.bones; const idx = mesh.geometry.getAttribute("skinIndex"); const w = mesh.geometry.getAttribute("skinWeight");
  if (!bones || !idx || !w) return;
  const remap = bones.map((b, i) => {
    if (!FACE_BONE.test(b.name)) return i;
    let p: THREE.Object3D | null = b.parent;
    while (p && (FACE_BONE.test(p.name) || !(p as THREE.Bone).isBone)) p = p.parent;
    const j = p ? bones.indexOf(p as THREE.Bone) : -1;
    return j >= 0 ? j : i;
  });
  if (remap.every((j, i) => j === i)) return;
  mesh.geometry = mesh.geometry.clone();
  const si = mesh.geometry.getAttribute("skinIndex") as THREE.BufferAttribute;
  for (let v = 0; v < si.count; v++) for (let k = 0; k < 4; k++) { const b = si.getComponent(v, k); const nb = remap[b]; if (nb !== undefined && nb !== b) si.setComponent(v, k, nb); }
  si.needsUpdate = true;
}

/** Copy blend shapes from the face meshes onto a covering mesh. Returns the number of shapes made. */
export function transferMorphs(sources: THREE.Mesh[], dst: THREE.Mesh): number {
  // Source vertices and deltas in world space (rest pose).
  type Shape = { name: string; deltas: Float32Array[] };
  const pts: number[] = []; const owner: { src: number; v: number }[] = [];
  const names = new Set<string>();
  for (const [si, s] of sources.entries()) {
    const pos = s.geometry.getAttribute("position"); const m = s.matrixWorld; const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) { v.fromBufferAttribute(pos, i).applyMatrix4(m); pts.push(v.x, v.y, v.z); owner.push({ src: si, v: i }); }
    for (const k of Object.keys(s.morphTargetDictionary ?? {})) names.add(k);
  }
  if (!owner.length || !names.size) return 0;
  // Grid for nearest-neighbour lookups.
  const box = new THREE.Box3(); for (let i = 0; i < pts.length; i += 3) box.expandByPoint(new THREE.Vector3(pts[i], pts[i + 1], pts[i + 2]));
  const size = box.getSize(new THREE.Vector3()); const extent = Math.max(size.x, size.y, size.z) || 1;
  const cell = extent / 40; const grid = new Map<string, number[]>();
  const key = (x: number, y: number, z: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  for (let i = 0; i < owner.length; i++) { const k = key(pts[i * 3]!, pts[i * 3 + 1]!, pts[i * 3 + 2]!); const l = grid.get(k); if (l) l.push(i); else grid.set(k, [i]); }
  // Falloff: full follow within ~2.5 % of the face size, fading to nothing by ~8 %.
  const near = extent * 0.025, far = extent * 0.08;
  const dpos = dst.geometry.getAttribute("position"); const dm = dst.matrixWorld; const dmInv = new THREE.Matrix3().setFromMatrix4(dm).invert();
  const srcLinear = sources.map((s) => new THREE.Matrix3().setFromMatrix4(s.matrixWorld));
  const shapes: Shape[] = [...names].map((name) => ({ name, deltas: [] }));
  const out = shapes.map(() => new Float32Array(dpos.count * 3));
  const v = new THREE.Vector3(), d = new THREE.Vector3();
  const reach = Math.ceil(far / cell);
  let touched = 0;
  for (let i = 0; i < dpos.count; i++) {
    v.fromBufferAttribute(dpos, i).applyMatrix4(dm);
    const cx = Math.floor(v.x / cell), cy = Math.floor(v.y / cell), cz = Math.floor(v.z / cell);
    // k = 4 nearest within `far`.
    const best: { j: number; d: number }[] = [];
    for (let x = -reach; x <= reach; x++) for (let y = -reach; y <= reach; y++) for (let z = -reach; z <= reach; z++) {
      const l = grid.get(`${cx + x},${cy + y},${cz + z}`); if (!l) continue;
      for (const j of l) {
        const dd = Math.hypot(pts[j * 3]! - v.x, pts[j * 3 + 1]! - v.y, pts[j * 3 + 2]! - v.z);
        if (dd > far) continue;
        if (best.length < 4) { best.push({ j, d: dd }); best.sort((a, b) => a.d - b.d); }
        else if (dd < best[3]!.d) { best[3] = { j, d: dd }; best.sort((a, b) => a.d - b.d); }
      }
    }
    if (!best.length) continue;
    const fall = best[0]!.d <= near ? 1 : Math.max(0, 1 - (best[0]!.d - near) / (far - near));
    if (fall <= 0) continue;
    touched++;
    const ws = best.map((b) => 1 / Math.max(1e-6, b.d)); const wsum = ws.reduce((a, b) => a + b, 0);
    for (const [si, shape] of shapes.entries()) {
      d.set(0, 0, 0);
      for (const [bi, b] of best.entries()) {
        const o = owner[b.j]!; const s = sources[o.src]!; const mi = s.morphTargetDictionary?.[shape.name]; if (mi === undefined) continue;
        const attr = s.geometry.morphAttributes.position![mi]!;
        const rel = s.geometry.morphTargetsRelative;
        const p = new THREE.Vector3().fromBufferAttribute(attr, o.v);
        if (!rel) p.sub(new THREE.Vector3().fromBufferAttribute(s.geometry.getAttribute("position"), o.v));
        p.applyMatrix3(srcLinear[o.src]!);
        d.addScaledVector(p, ws[bi]! / wsum);
      }
      d.multiplyScalar(fall).applyMatrix3(dmInv);
      out[si]!.set([d.x, d.y, d.z], i * 3);
    }
  }
  if (!touched) return 0;
  const g = dst.geometry.clone();
  g.morphAttributes.position = out.map((a) => new THREE.BufferAttribute(a, 3));
  g.morphTargetsRelative = true;
  dst.geometry = g;
  dst.updateMorphTargets();
  // updateMorphTargets names targets from userData; set the dictionary explicitly.
  dst.morphTargetDictionary = Object.fromEntries(shapes.map((s, i) => [s.name, i]));
  dst.morphTargetInfluences = new Array(shapes.length).fill(0);
  dst.userData.apexTransferredMorphs = true;
  return shapes.length;
}
