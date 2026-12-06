/**
 * Large models (maps over ~1M triangles): split big static meshes into spatial chunks so the
 * renderer skips what's off screen, and give each chunk two simplified levels of detail
 * (meshoptimizer, MIT) that switch in with distance.
 *
 * Chunk meshes keep the source mesh's name and material, so material overrides still apply.
 * Lower LOD levels are marked `userData.lodLevel > 0`; anything that walks meshes for geometry
 * (triangle counts, snapping, physics colliders, path tracing) should skip them.
 */
import * as THREE from "three";
import { MeshoptSimplifier } from "meshoptimizer";

export interface LargeModelOptions {
  /** Only models with more triangles than this are processed. */
  threshold?: number;
  /** Rough triangle budget per chunk. */
  chunkTriangles?: number;
  /** Meshes smaller than this stay as they are. */
  minMeshTriangles?: number;
}

export interface LargeModelReport { triangles: number; chunks: number; lodTriangles: [number, number, number]; ms: number }

const isLower = (o: THREE.Object3D) => (o.userData.lodLevel ?? 0) > 0;
export const isLowerLod = isLower;

const triCount = (g: THREE.BufferGeometry) => Math.floor((g.index ? g.index.count : g.attributes.position!.count) / 3);

export function modelTriangles(root: THREE.Object3D): number {
  let n = 0;
  root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !isLower(m)) n += triCount(m.geometry); });
  return n;
}

/** A compacted copy of `geo` holding only the triangles in `tris` (triangle indices). */
function extract(geo: THREE.BufferGeometry, index: ArrayLike<number>, tris: Uint32Array, count: number): THREE.BufferGeometry {
  const remap = new Map<number, number>();
  const outIdx = new Uint32Array(count * 3);
  for (let t = 0; t < count; t++) for (let k = 0; k < 3; k++) {
    const v = index[tris[t]! * 3 + k]!;
    let r = remap.get(v);
    if (r === undefined) { r = remap.size; remap.set(v, r); }
    outIdx[t * 3 + k] = r;
  }
  const out = new THREE.BufferGeometry();
  const order = new Uint32Array(remap.size);
  for (const [src, dst] of remap) order[dst] = src;
  for (const [name, attr] of Object.entries(geo.attributes)) {
    const a = attr as THREE.BufferAttribute;
    const size = a.itemSize, Arr = (a.array as Float32Array).constructor as new (n: number) => Float32Array;
    const arr = new Arr(order.length * size);
    for (let i = 0; i < order.length; i++) for (let c = 0; c < size; c++) arr[i * size + c] = a.getComponent(order[i]!, c);
    out.setAttribute(name, new THREE.BufferAttribute(arr, size, a.normalized));
  }
  out.setIndex(new THREE.BufferAttribute(outIdx, 1));
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

/** Simplified index buffer for `geo` at `ratio` of its triangles; seams between chunks stay closed. */
function simplified(geo: THREE.BufferGeometry, ratio: number, error: number): THREE.BufferGeometry | null {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const positions = pos.array instanceof Float32Array && pos.itemSize === 3 && !(pos as unknown as { isInterleavedBufferAttribute?: boolean }).isInterleavedBufferAttribute
    ? pos.array : Float32Array.from({ length: pos.count * 3 }, (_, i) => pos.getComponent(Math.floor(i / 3), i % 3));
  const idx = Uint32Array.from(geo.index!.array as ArrayLike<number>);
  const target = Math.max(3, Math.floor((idx.length * ratio) / 3) * 3);
  const [out] = MeshoptSimplifier.simplify(idx, positions, 3, target, error, ["LockBorder"]);
  if (out.length < 3 || out.length >= idx.length * 0.9) return null;
  const g = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(geo.attributes)) g.setAttribute(name, attr); // shared vertices
  g.setIndex(new THREE.BufferAttribute(out, 1));
  g.boundingBox = geo.boundingBox; g.boundingSphere = geo.boundingSphere;
  return g;
}

/** Group a mesh's triangles into roughly square XZ grid cells of about `perChunk` triangles. */
function chunkTriangles(geo: THREE.BufferGeometry, index: ArrayLike<number>, first: number, count: number, perChunk: number): { tris: Uint32Array; n: number }[] {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const cx = new Float32Array(count), cz = new Float32Array(count);
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let t = 0; t < count; t++) {
    const a = index[(first + t) * 3]!, b = index[(first + t) * 3 + 1]!, c = index[(first + t) * 3 + 2]!;
    const x = (pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3, z = (pos.getZ(a) + pos.getZ(b) + pos.getZ(c)) / 3;
    cx[t] = x; cz[t] = z;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z);
  }
  const cells = Math.max(1, Math.ceil(count / perChunk));
  const w = Math.max(1e-6, x1 - x0), d = Math.max(1e-6, z1 - z0);
  const nx = Math.max(1, Math.round(Math.sqrt((cells * w) / d))), nz = Math.max(1, Math.ceil(cells / nx));
  const bucket = new Uint32Array(count), sizes = new Uint32Array(nx * nz);
  for (let t = 0; t < count; t++) {
    const i = Math.min(nx - 1, Math.floor(((cx[t]! - x0) / w) * nx)), j = Math.min(nz - 1, Math.floor(((cz[t]! - z0) / d) * nz));
    bucket[t] = j * nx + i; sizes[j * nx + i]!++;
  }
  const out = Array.from(sizes, (n) => ({ tris: new Uint32Array(n), n: 0 }));
  for (let t = 0; t < count; t++) { const o = out[bucket[t]!]!; o.tris[o.n++] = first + t; }
  return out.filter((o) => o.n > 0);
}

/**
 * Split and LOD a large model in place. Skinned and morphing meshes are left alone.
 * Returns null when the model is under the threshold.
 */
export async function optimizeLargeModel(root: THREE.Object3D, opts: LargeModelOptions = {}): Promise<LargeModelReport | null> {
  const threshold = opts.threshold ?? 1_000_000, per = opts.chunkTriangles ?? 60_000, minTris = opts.minMeshTriangles ?? 20_000;
  const total = modelTriangles(root);
  if (total <= threshold) return null;
  const t0 = performance.now();
  await MeshoptSimplifier.ready;
  const targets: THREE.Mesh[] = [];
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || (m as THREE.SkinnedMesh).isSkinnedMesh || m.morphTargetInfluences?.length || (m as THREE.InstancedMesh).isInstancedMesh) return;
    if (triCount(m.geometry) >= minTris) targets.push(m);
  });
  const report: LargeModelReport = { triangles: total, chunks: 0, lodTriangles: [0, 0, 0], ms: 0 };
  for (const mesh of targets) {
    const geo = mesh.geometry;
    const index: ArrayLike<number> = geo.index ? geo.index.array : Uint32Array.from({ length: geo.attributes.position!.count }, (_, i) => i);
    const allTris = Math.floor(index.length / 3);
    // One part per material group (or the whole mesh).
    const groups = geo.groups.length ? geo.groups : [{ start: 0, count: allTris * 3, materialIndex: 0 }];
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const holder = new THREE.Group();
    holder.name = mesh.name;
    holder.position.copy(mesh.position); holder.quaternion.copy(mesh.quaternion); holder.scale.copy(mesh.scale);
    holder.userData = { ...mesh.userData, largeModelChunks: true };
    for (const g of groups) {
      const mat = mats[g.materialIndex ?? 0] ?? mats[0]!;
      for (const chunk of chunkTriangles(geo, index, Math.floor(g.start / 3), Math.floor(Math.min(g.count, index.length - g.start) / 3), per)) {
        const full = extract(geo, index, chunk.tris, chunk.n);
        const lod = new THREE.LOD();
        lod.name = mesh.name;
        const r = full.boundingSphere!.radius || 1;
        const make = (gg: THREE.BufferGeometry, level: number) => {
          const m = new THREE.Mesh(gg, mat);
          m.name = mesh.name; m.castShadow = mesh.castShadow; m.receiveShadow = mesh.receiveShadow;
          m.userData = { ...mesh.userData, lodLevel: level };
          report.lodTriangles[level as 0 | 1 | 2] += triCount(gg);
          return m;
        };
        lod.addLevel(make(full, 0), 0);
        const l1 = simplified(full, 0.3, 0.01), l2 = simplified(full, 0.08, 0.04);
        // Switch when the chunk is small on screen: a few chunk radii away.
        if (l1) lod.addLevel(make(l1, 1), r * 3 + 40);
        if (l2) lod.addLevel(make(l2, 2), r * 8 + 120);
        holder.add(lod);
        report.chunks++;
      }
    }
    for (const c of [...mesh.children]) holder.add(c);
    mesh.parent?.add(holder);
    mesh.removeFromParent();
  }
  report.ms = Math.round(performance.now() - t0);
  return report;
}
