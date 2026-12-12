/** Choosing what to import from an unpacked zip. */

export interface ImportExts { video: string[]; audio: string[]; image: string[]; model3d: string[] }

/** Most complete format first when a zip carries the same model more than once. */
const MODEL_PRIORITY = ["glb", "gltf", "fbx", "dae", "vrm", "usdz", "usdc", "usd", "usda", "obj", "3mf", "ply", "stl", "3ds", "step", "stp", "iges", "igs", "amf", "vox", "bvh"];

const ext = (p: string) => (/\.([^./\\]+)$/.exec(p)?.[1] ?? "").toLowerCase();
const stem = (p: string) => (p.split(/[\\/]/).pop() ?? p).replace(/\.[^.]+$/, "").toLowerCase();

/**
 * Model files win: a model zip's textures load with the model, so they aren't imported as
 * separate images. One file per model name, in the best format available. A zip with no
 * models imports its video, audio and images.
 */
export function pickArchiveImports(files: string[], exts: ImportExts): string[] {
  const has = (list: string[]) => (p: string) => list.includes(ext(p));
  const models = files.filter(has(exts.model3d));
  if (models.length) {
    const rank = (p: string) => { const i = MODEL_PRIORITY.indexOf(ext(p)); return i < 0 ? MODEL_PRIORITY.length : i; };
    const best = new Map<string, string>();
    for (const m of models) {
      const k = stem(m), cur = best.get(k);
      if (!cur || rank(m) < rank(cur) || (rank(m) === rank(cur) && m.length < cur.length)) best.set(k, m);
    }
    return [...best.values()].sort();
  }
  return files.filter((p) => has(exts.video)(p) || has(exts.audio)(p) || has(exts.image)(p)).sort();
}

export const isZip = (p: string) => /\.zip$/i.test(p);
