/**
 * 3D model loading (every Model3DFormat) into Three.js objects, plus the
 * Model3DInfo summary the UI shows. Parsing from bytes is separated from file
 * access so the summaries are unit-tested in Node.
 */
import { isLowerLod, optimizeLargeModel } from "./large-model";
import * as THREE from "three";
import type { Model3DFormat, Model3DInfo, Vec3 } from "@apex/contract";
import { FLICKS_PER_SECOND } from "@apex/contract";

export interface LoadedModel {
  root: THREE.Object3D;
  animations: THREE.AnimationClip[];
  parts: Model3DInfo["parts"];
  /** VRM humanoid helper, when the file is a VRM avatar. */
  vrm?: unknown;
}

export type ResourceUrl = (relative: string) => string;

/** Summarise a loaded model. */
export function modelInfo(format: Model3DFormat, m: LoadedModel): Model3DInfo {
  let meshCount = 0, triangleCount = 0, hasSkeleton = false;
  const materials = new Set<string>();
  m.root.updateMatrixWorld(true);
  const box = new THREE.Box3();
  m.root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh && !(o as THREE.Points).isPoints) return;
    if (isLowerLod(mesh)) return; // simplified copies of a chunk
    meshCount++;
    if ((o as THREE.SkinnedMesh).isSkinnedMesh) hasSkeleton = true;
    const g = mesh.geometry as THREE.BufferGeometry | undefined;
    if (g) {
      const n = g.index ? g.index.count : g.getAttribute("position")?.count ?? 0;
      if (mesh.isMesh) triangleCount += Math.floor(n / 3);
      g.computeBoundingBox();
      if (g.boundingBox) box.union(g.boundingBox.clone().applyMatrix4(o.matrixWorld));
    }
    const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const mat of mats) materials.add(mat.uuid);
  });
  const bones: { name: string; parent?: string; pos?: [number, number, number]; rot?: [number, number, number, number] }[] = [];
  const morphs = new Set<string>();
  m.root.traverse((o) => {
    if ((o as THREE.Bone).isBone && o.name) bones.push({ name: o.name, ...((o.parent as THREE.Bone | null)?.isBone && o.parent!.name ? { parent: o.parent!.name } : {}), pos: [o.position.x, o.position.y, o.position.z], rot: [o.quaternion.x, o.quaternion.y, o.quaternion.z, o.quaternion.w] });
    const dict = (o as THREE.Mesh).morphTargetDictionary;
    if (dict) for (const k of Object.keys(dict)) morphs.add(k);
  });
  const min: Vec3 = box.isEmpty() ? [0, 0, 0] : [box.min.x, box.min.y, box.min.z];
  const max: Vec3 = box.isEmpty() ? [0, 0, 0] : [box.max.x, box.max.y, box.max.z];
  return {
    format, meshCount, triangleCount, materialCount: materials.size,
    bounds: { min, max },
    ...(bones.length ? { bones } : {}),
    ...(morphs.size ? { morphTargets: [...morphs] } : {}),
    animations: m.animations.map((a) => ({ name: a.name || "Animation", duration: Math.round(a.duration * FLICKS_PER_SECOND) })),
    hasSkeleton,
    parts: m.parts,
  };
}

const defaultMaterial = () => new THREE.MeshStandardMaterial({ color: 0xb8bcc4, metalness: 0.1, roughness: 0.6 });

function geometryModel(g: THREE.BufferGeometry, name: string, colors = false): LoadedModel {
  if (!g.getAttribute("normal")) g.computeVertexNormals();
  const mat = defaultMaterial();
  if (colors && g.getAttribute("color")) mat.vertexColors = true;
  const mesh = new THREE.Mesh(g, mat);
  mesh.name = name;
  const root = new THREE.Group();
  root.add(mesh);
  return { root, animations: [], parts: [] };
}

function partsOf(root: THREE.Object3D): Model3DInfo["parts"] {
  const parts: Model3DInfo["parts"] = [];
  root.traverse((o) => {
    if (o === root || !o.name) return;
    const p: Model3DInfo["parts"][number] = { id: o.uuid, name: o.name };
    if (o.parent && o.parent !== root && o.parent.name) p.parentId = o.parent.uuid;
    if (parts.length < 2000) parts.push(p);
  });
  return parts;
}

const text = (b: ArrayBuffer) => new TextDecoder().decode(b);

/**
 * Parse model bytes. `url` resolves external resources (textures, .bin,
 * .mtl) relative to the model file.
 */
export async function parseModel(format: Model3DFormat, data: ArrayBuffer, url: ResourceUrl = (r) => r): Promise<LoadedModel> {
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((u) => (/^(data|blob|https?|apex-media):/.test(u) ? u : url(u)));
  // Loaders return the scene before its textures arrive; track them so the model is only
  // handed out complete (otherwise the first rendered/exported frames are untextured).
  let open = 0;
  const waiters: (() => void)[] = [];
  const settle = () => { if (open === 0) for (const w of waiters.splice(0)) w(); };
  const { itemStart, itemEnd, itemError } = manager;
  manager.itemStart = (u: string) => { open++; itemStart.call(manager, u); };
  manager.itemEnd = (u: string) => { open = Math.max(0, open - 1); itemEnd.call(manager, u); settle(); };
  manager.itemError = (u: string) => { open = Math.max(0, open - 1); itemError.call(manager, u); settle(); };
  const resources = () => new Promise<void>((res) => { if (open === 0) res(); else { waiters.push(res); setTimeout(res, 120_000); } });
  const m = await parseModelWith(format, data, url, manager);
  await resources();
  removeBlendShapeSources(m.root);
  // Loaders that drop weights beyond 4 influences (FBX) leave the rest un-normalised,
  // which pulls vertices toward the origin (e.g. a face rig's mouth hangs open).
  m.root.traverse((o) => { const sk = o as THREE.SkinnedMesh; if (sk.isSkinnedMesh) sk.normalizeSkinWeights(); });
  // Maps over ~1M triangles: spatial chunks with simplified levels of detail.
  const big = await optimizeLargeModel(m.root);
  if (big) console.info(`large model: ${big.triangles} triangles → ${big.chunks} chunks, LOD ${big.lodTriangles.join("/")} in ${big.ms} ms`);
  return m;
}

/**
 * Some exporters (Maya/Fuse FBX) leave each blend shape's sculpt target in the
 * file as its own visible mesh, sitting exactly on top of the character. They
 * are named after the shape and have the base mesh's vertex count; drop them.
 */
export function removeBlendShapeSources(root: THREE.Object3D): number {
  const shapes = new Map<string, number>(); // morph name → vertex count of the mesh that owns it
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.morphTargetDictionary) return;
    const n = (mesh.geometry as THREE.BufferGeometry).getAttribute("position")?.count ?? 0;
    for (const k of Object.keys(mesh.morphTargetDictionary)) shapes.set(k, n);
  });
  if (!shapes.size) return 0;
  const drop: THREE.Object3D[] = [];
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || mesh.morphTargetDictionary || (mesh as THREE.SkinnedMesh).isSkinnedMesh) return;
    const n = shapes.get(mesh.name);
    const count = (mesh.geometry as THREE.BufferGeometry).getAttribute("position")?.count ?? -1;
    if (n !== undefined && Math.abs(count - n) <= Math.max(16, n * 0.001)) drop.push(mesh);
  });
  for (const d of drop) { d.removeFromParent(); (d as THREE.Mesh).geometry.dispose(); }
  return drop.length;
}

async function parseModelWith(format: Model3DFormat, data: ArrayBuffer, url: ResourceUrl, manager: THREE.LoadingManager): Promise<LoadedModel> {
  switch (format) {
    case "stl": {
      const { STLLoader } = await import("three/examples/jsm/loaders/STLLoader.js");
      return geometryModel(new STLLoader(manager).parse(data), "STL", true);
    }
    case "ply": {
      const { PLYLoader } = await import("three/examples/jsm/loaders/PLYLoader.js");
      return geometryModel(new PLYLoader(manager).parse(data), "PLY", true);
    }
    case "obj": {
      const { OBJLoader } = await import("three/examples/jsm/loaders/OBJLoader.js");
      const src = text(data);
      const loader = new OBJLoader(manager);
      const mtl = /^\s*mtllib\s+(.+)$/m.exec(src)?.[1]?.trim();
      if (mtl) {
        try {
          const { MTLLoader } = await import("three/examples/jsm/loaders/MTLLoader.js");
          const mats = await new MTLLoader(manager).loadAsync(url(mtl));
          mats.preload();
          loader.setMaterials(mats);
        } catch { /* missing .mtl: default materials */ }
      }
      const root = loader.parse(src);
      return { root, animations: [], parts: partsOf(root) };
    }
    case "gltf": case "glb": case "vrm": {
      const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
      const loader = new GLTFLoader(manager);
      if (format === "vrm") {
        const { VRMLoaderPlugin } = await import("@pixiv/three-vrm");
        loader.register((p) => new VRMLoaderPlugin(p) as unknown as import("three/examples/jsm/loaders/GLTFLoader.js").GLTFLoaderPlugin);
      }
      const { withGltfDecoders } = await import("./gltf-decoders");
      await withGltfDecoders(loader, format === "gltf" ? text(data) : data);
      const gltf = await loader.parseAsync(format === "gltf" ? text(data) : data, "");
      const vrm = (gltf.userData as { vrm?: { scene: THREE.Object3D } }).vrm;
      const root = vrm?.scene ?? gltf.scene;
      return { root, animations: gltf.animations, parts: partsOf(root), ...(vrm ? { vrm } : {}) };
    }
    case "bvh": {
      const { parseBvh } = await import("./bvh");
      const m = await parseBvh(text(data));
      return { root: m.root, animations: m.animations, parts: partsOf(m.root) };
    }
    case "fbx": {
      const { FBXLoader } = await import("three/examples/jsm/loaders/FBXLoader.js");
      const root = new FBXLoader(manager).parse(data, "");
      return { root, animations: root.animations ?? [], parts: partsOf(root) };
    }
    case "dae": {
      const { ColladaLoader } = await import("three/examples/jsm/loaders/ColladaLoader.js");
      const c = new ColladaLoader(manager).parse(text(data), "");
      if (!c) throw new Error("Not a valid Collada file");
      return { root: c.scene, animations: c.scene.animations ?? [], parts: partsOf(c.scene) };
    }
    case "3mf": {
      const { ThreeMFLoader } = await import("three/examples/jsm/loaders/3MFLoader.js");
      const root = new ThreeMFLoader(manager).parse(data);
      return { root, animations: [], parts: partsOf(root) };
    }
    case "amf": {
      const { AMFLoader } = await import("three/examples/jsm/loaders/AMFLoader.js");
      const root = new AMFLoader(manager).parse(data);
      return { root, animations: [], parts: partsOf(root) };
    }
    case "3ds": {
      const { TDSLoader } = await import("three/examples/jsm/loaders/TDSLoader.js");
      const root = new TDSLoader(manager).parse(data, "");
      return { root, animations: [], parts: partsOf(root) };
    }
    case "usdz": {
      // USDLoader reads .usdz packages, binary .usdc and text .usda (.usd can be either).
      // The older USDZLoader stays as a fallback for packages the new one rejects.
      const head = new TextDecoder().decode(new Uint8Array(data, 0, Math.min(8, data.byteLength)));
      try {
        const mod = await import("three/examples/jsm/loaders/USDLoader.js") as unknown as { USDLoader: new (m: THREE.LoadingManager) => { parse(d: ArrayBuffer | string, path?: string): THREE.Object3D } };
        const root = new mod.USDLoader(manager).parse(head.startsWith("#usda") ? new TextDecoder().decode(data) : data, "");
        if (root) return { root, animations: [], parts: partsOf(root) };
      } catch (e) {
        if (!(head.startsWith("PK"))) throw e;
      }
      const old = await import("three/examples/jsm/loaders/USDZLoader.js") as unknown as { USDZLoader: new (m: THREE.LoadingManager) => { parse(d: ArrayBuffer): THREE.Object3D } };
      const root = new old.USDZLoader(manager).parse(data);
      return { root, animations: [], parts: partsOf(root) };
    }
    case "vox": {
      const mod = await import("three/examples/jsm/loaders/VOXLoader.js") as unknown as {
        VOXLoader: new (m: THREE.LoadingManager) => { parse(d: ArrayBuffer): unknown };
        VOXMesh?: new (chunk: unknown) => THREE.Mesh;
        buildMesh?: (chunk: unknown) => THREE.Mesh;
      };
      const res = new mod.VOXLoader(manager).parse(data) as unknown;
      const chunks: unknown[] = Array.isArray(res) ? res : ((res as { chunks?: unknown[] }).chunks ?? []);
      const root = (res as { scene?: THREE.Object3D }).scene ?? new THREE.Group();
      if (!(res as { scene?: THREE.Object3D }).scene) {
        for (const c of chunks) {
          const mesh = mod.buildMesh ? mod.buildMesh(c) : mod.VOXMesh ? new mod.VOXMesh(c) : null;
          if (mesh) root.add(mesh);
        }
      }
      return { root, animations: [], parts: [] };
    }
    case "step": case "iges":
      return parseCad(format, data);
  }
}

/* ------------------------------- CAD (OCCT) ------------------------------- */

interface OcctMesh { name?: string; color?: [number, number, number]; attributes: { position: { array: number[] }; normal?: { array: number[] } }; index?: { array: number[] } }
interface OcctNode { name?: string; meshes: number[]; children: OcctNode[] }
interface OcctResult { success: boolean; root: OcctNode; meshes: OcctMesh[] }
interface Occt { ReadStepFile(d: Uint8Array, p: unknown): OcctResult; ReadIgesFile(d: Uint8Array, p: unknown): OcctResult }

let occtPromise: Promise<Occt> | null = null;
/** Set by the bundling entry (Vite asset URL of occt-import-js.wasm). */
export let occtWasmUrl: string | null = null;
export const setOcctWasmUrl = (u: string): void => { occtWasmUrl = u; };

async function occt(): Promise<Occt> {
  if (!occtPromise) {
    occtPromise = (async () => {
      const mod = await import("occt-import-js") as unknown as { default: (o: object) => Promise<Occt> };
      const factory = mod.default;
      const quiet = (...a: unknown[]) => console.warn("[engine/occt]", ...a);
      return factory({
        print: () => undefined,
        printErr: quiet,
        ...(occtWasmUrl ? { locateFile: () => occtWasmUrl } : {}),
      });
    })();
    occtPromise.catch(() => { occtPromise = null; });
  }
  return occtPromise;
}

async function parseCad(format: "step" | "iges", data: ArrayBuffer): Promise<LoadedModel> {
  const o = await occt();
  const res = format === "step" ? o.ReadStepFile(new Uint8Array(data), null) : o.ReadIgesFile(new Uint8Array(data), null);
  if (!res.success) throw new Error(`Couldn't read the ${format.toUpperCase()} file`);
  const meshes = res.meshes.map((m, i) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(m.attributes.position.array, 3));
    if (m.attributes.normal) g.setAttribute("normal", new THREE.Float32BufferAttribute(m.attributes.normal.array, 3));
    else g.computeVertexNormals();
    if (m.index) g.setIndex(m.index.array);
    const mat = defaultMaterial();
    if (m.color) mat.color.setRGB(m.color[0], m.color[1], m.color[2], THREE.SRGBColorSpace);
    const mesh = new THREE.Mesh(g, mat);
    mesh.name = m.name || `Body ${i + 1}`;
    return mesh;
  });
  const parts: Model3DInfo["parts"] = [];
  const build = (n: OcctNode, parentId?: string): THREE.Object3D => {
    const grp = new THREE.Group();
    grp.name = n.name || "Assembly";
    parts.push({ id: grp.uuid, name: grp.name, ...(parentId ? { parentId } : {}) });
    for (const mi of n.meshes) { const m = meshes[mi]; if (m) grp.add(m.parent ? m.clone() : m); }
    for (const c of n.children) grp.add(build(c, grp.uuid));
    return grp;
  };
  const root = build(res.root);
  return { root, animations: [], parts };
}
