/**
 * Loose PBR texture sets: many downloaded models (Sketchfab, Substance exports)
 * ship an FBX/OBJ without texture references plus a folder of maps named after
 * each material, e.g. "Helmet_Base_color.png", "Helmet_Normal_OpenGL.png".
 * This matches those files to materials and builds MeshStandardMaterials.
 */
import * as THREE from "three";
import png16WorkerUrl from "./png16-worker.ts?worker&url";

export type MapSlot = "base" | "normal" | "normalDX" | "metal" | "rough" | "ao" | "emissive" | "opacity" | "orm";
export type TextureSet = Partial<Record<MapSlot, string>>;

const SLOT_WORDS: [MapSlot, RegExp][] = [
  // Order matters: more specific patterns first.
  ["orm", /(^|[^a-z])(orm|occlusion_?roughness_?metal(lic|ness)?|arm)$/],
  ["normalDX", /normal[_ ]?(map)?[_ ]?(directx|dx)$/],
  ["normal", /(normal[_ ]?(map)?([_ ]?(opengl|gl))?|nrm|nor)$/],
  ["base", /(base[_ ]?colou?r|basecolou?r|albedo|diffuse|diff|col|colou?r|base)$/],
  ["metal", /(metal(lic|ness)?|mtl)$/],
  ["rough", /(rough(ness)?|rgh)$/],
  ["ao", /(ambient[_ ]?occlusion|occlusion|ao)$/],
  ["emissive", /(emissive|emission|emit|glow)$/],
  ["opacity", /(opacity|alpha|transparency)$/],
];

const IMG = /\.(png|jpe?g|webp|bmp|gif)$/i;
const stem = (p: string) => p.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "");
const norm = (s: string) => s.toLowerCase().replace(/[\s.-]+/g, "_");

/** Which material each image belongs to and which map it is. */
export function matchTextureSets(materialNames: string[], files: string[]): Map<string, TextureSet> {
  const out = new Map<string, TextureSet>();
  // Longest names first so "ChestPlate" wins over "Chest".
  const mats = [...new Set(materialNames.filter(Boolean))].sort((a, b) => b.length - a.length);
  for (const f of files) {
    if (!IMG.test(f)) continue;
    const s = norm(stem(f));
    const mat = mats.find((m) => { const n = norm(m); return s.startsWith(n + "_") || s === n; });
    if (!mat) continue;
    const rest = s.slice(norm(mat).length).replace(/^_+/, "") || "base";
    const slot = SLOT_WORDS.find(([, re]) => re.test(rest))?.[0];
    if (!slot) continue;
    const set = out.get(mat) ?? {};
    if (!set[slot]) set[slot] = f;
    out.set(mat, set);
  }
  // Prefer OpenGL normals; fall back to DirectX (green flipped).
  for (const set of out.values()) if (set.normal && set.normalDX) delete set.normalDX;
  return out;
}

type Png16Reply = { id: number; w?: number; h?: number; data?: Uint16Array; skip?: boolean; error?: string };
let worker: Worker | null | undefined;
let nextId = 0;
const pending = new Map<number, (r: Png16Reply) => void>();

function png16Worker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = new Worker(png16WorkerUrl, { type: "module" });
    worker.onmessage = (e: MessageEvent<Png16Reply>) => { pending.get(e.data.id)?.(e.data); pending.delete(e.data.id); };
    worker.onerror = () => { for (const r of pending.values()) r({ id: -1, error: "worker failed" }); pending.clear(); worker = null; };
  } catch { worker = null; }
  return worker;
}

/** Main-thread fallback (used only when the worker can't start). */
async function decode16Here(buf: ArrayBuffer): Promise<Png16Reply> {
  const { decode } = await import("fast-png");
  const img = decode(new Uint8Array(buf));
  if (img.depth !== 16) return { id: 0, skip: true };
  const { width: w, height: h, channels: ch } = img;
  const src = img.data as Uint16Array, lut = new Uint16Array(65536), one = THREE.DataUtils.toHalfFloat(1);
  for (let i = 0; i < 65536; i++) lut[i] = THREE.DataUtils.toHalfFloat(i / 65535);
  const out = new Uint16Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const si = ((h - 1 - y) * w + x) * ch, di = (y * w + x) * 4;
    if (ch >= 3) { out[di] = lut[src[si]!]!; out[di + 1] = lut[src[si + 1]!]!; out[di + 2] = lut[src[si + 2]!]!; }
    else { const v = lut[src[si]!]!; out[di] = out[di + 1] = out[di + 2] = v; }
    out[di + 3] = ch === 4 ? lut[src[si + 3]!]! : ch === 2 ? lut[src[si + 1]!]! : one;
  }
  return { id: 0, w, h, data: out };
}

/** 16-bit PNGs (common for normal maps) keep their full precision as half-float textures. */
async function decode16(buf: ArrayBuffer): Promise<THREE.DataTexture | null> {
  const wk = png16Worker();
  let r: Png16Reply;
  if (wk) {
    const id = ++nextId;
    r = await new Promise<Png16Reply>((res) => { pending.set(id, res); wk.postMessage({ id, buf: buf.slice(0) }); });
    if (r.error) r = await decode16Here(buf);
  } else r = await decode16Here(buf);
  if (!r.data || !r.w || !r.h) return null;
  const t = new THREE.DataTexture(r.data, r.w, r.h, THREE.RGBAFormat, THREE.HalfFloatType);
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true;
  return t;
}

/** Decodes an image file at its full resolution and bit depth. */
async function loadTexture(url: string, color: boolean): Promise<THREE.Texture | null> {
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    const buf = await r.arrayBuffer();
    const u8 = new Uint8Array(buf, 0, Math.min(32, buf.byteLength));
    const isPng16 = u8[0] === 0x89 && u8[1] === 0x50 && u8[24] === 16;
    let t: THREE.Texture | null = isPng16 ? await decode16(buf) : null;
    if (!t) {
      const bmp = await createImageBitmap(new Blob([buf]), { imageOrientation: "flipY", colorSpaceConversion: "none", premultiplyAlpha: "none" });
      t = new THREE.Texture(bmp as unknown as HTMLImageElement);
      t.flipY = false; // already flipped while decoding
    }
    t.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 16;
    t.needsUpdate = true;
    return t;
  } catch {
    return null;
  }
}

/**
 * Replaces untextured materials whose names match a texture set.
 * Maps load at full resolution and bit depth, one at a time to bound peak memory.
 */
export async function applyTextureSets(root: THREE.Object3D, files: string[], url: (path: string) => string): Promise<number> {
  const meshes: THREE.Mesh[] = [];
  root.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh); });
  const names = meshes.flatMap((m) => [m.material].flat().map((x) => x.name));
  const sets = matchTextureSets(names, files);
  if (!sets.size) return 0;
  const built = new Map<string, THREE.MeshStandardMaterial>();
  for (const [name, set] of sets) {
    const old = meshes.flatMap((m) => [m.material].flat()).find((x) => x.name === name) as THREE.MeshPhongMaterial | undefined;
    if (old && (old as { map?: THREE.Texture | null }).map) continue; // the model already references its own textures
    const m = new THREE.MeshStandardMaterial({ name, color: 0xffffff, metalness: set.metal || set.orm ? 1 : 0, roughness: 1 });
    if (old && "side" in old) m.side = old.side;
    if (set.base) m.map = await loadTexture(url(set.base), true);
    const nrm = set.normal ?? set.normalDX;
    if (nrm) { m.normalMap = await loadTexture(url(nrm), false); if (set.normalDX && !set.normal) m.normalScale.set(1, -1); }
    if (set.orm) {
      const t = await loadTexture(url(set.orm), false);
      m.aoMap = t; m.roughnessMap = t; m.metalnessMap = t;
    } else {
      if (set.metal) m.metalnessMap = await loadTexture(url(set.metal), false);
      if (set.rough) m.roughnessMap = await loadTexture(url(set.rough), false);
      if (set.ao) m.aoMap = await loadTexture(url(set.ao), false);
    }
    if (set.emissive) { m.emissiveMap = await loadTexture(url(set.emissive), true); m.emissive.set(0xffffff); }
    if (set.opacity) { m.alphaMap = await loadTexture(url(set.opacity), false); m.transparent = true; }
    if (!set.metal && !set.orm) m.metalness = 0;
    built.set(name, m);
  }
  for (const mesh of meshes) {
    const swap = (x: THREE.Material) => {
      const n = built.get(x.name);
      if (!n) return x;
      if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) { /* skinning is automatic in current three */ }
      x.dispose();
      return n;
    };
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swap) : swap(mesh.material);
  }
  return built.size;
}
