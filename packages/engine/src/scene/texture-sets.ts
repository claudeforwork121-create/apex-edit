/**
 * Loose PBR texture sets: many downloaded models (Sketchfab, Substance exports)
 * ship an FBX/OBJ without texture references plus a folder of maps named after
 * each material, e.g. "Helmet_Base_color.png", "Helmet_Normal_OpenGL.png".
 * This matches those files to materials and builds MeshStandardMaterials.
 */
import * as THREE from "three";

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

/** Decodes an image file, downscaled to at most maxSize on its longest side. */
async function loadTexture(url: string, maxSize: number, color: boolean): Promise<THREE.Texture | null> {
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    const full = await createImageBitmap(await r.blob(), { imageOrientation: "flipY", colorSpaceConversion: "none", premultiplyAlpha: "none" });
    let bmp = full;
    const big = Math.max(full.width, full.height);
    if (big > maxSize) {
      const k = maxSize / big;
      bmp = await createImageBitmap(full, { resizeWidth: Math.round(full.width * k), resizeHeight: Math.round(full.height * k), resizeQuality: "high", premultiplyAlpha: "none" });
      full.close();
    }
    const t = new THREE.Texture(bmp as unknown as HTMLImageElement);
    t.flipY = false; // already flipped while decoding
    t.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    t.needsUpdate = true;
    return t;
  } catch {
    return null;
  }
}

/**
 * Replaces untextured materials whose names match a texture set. Maps load one
 * at a time to keep peak memory bounded (8K source maps are common).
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
    if (set.base) m.map = await loadTexture(url(set.base), 4096, true);
    const nrm = set.normal ?? set.normalDX;
    if (nrm) { m.normalMap = await loadTexture(url(nrm), 4096, false); if (set.normalDX && !set.normal) m.normalScale.set(1, -1); }
    if (set.orm) {
      const t = await loadTexture(url(set.orm), 2048, false);
      m.aoMap = t; m.roughnessMap = t; m.metalnessMap = t;
    } else {
      if (set.metal) m.metalnessMap = await loadTexture(url(set.metal), 2048, false);
      if (set.rough) m.roughnessMap = await loadTexture(url(set.rough), 2048, false);
      if (set.ao) m.aoMap = await loadTexture(url(set.ao), 2048, false);
    }
    if (set.emissive) { m.emissiveMap = await loadTexture(url(set.emissive), 2048, true); m.emissive.set(0xffffff); }
    if (set.opacity) { m.alphaMap = await loadTexture(url(set.opacity), 2048, false); m.transparent = true; }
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
