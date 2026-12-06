/** Writes the starter maps into the map library as .glb files with map.json and a thumbnail. */
import type * as THREE from "three";
import { buildStarterMap, STARTER_MAPS, type StarterMap, type StarterMapId } from "./maps";
import { joinPath, type MapManifest } from "../maps";

/** Bump when the generators change so installed copies are rebuilt. */
export const STARTER_MAPS_VERSION = 2; // 2: tiling detail textures

export async function exportGlb(group: THREE.Object3D): Promise<Uint8Array> {
  const { GLTFExporter } = await import("three/examples/jsm/exporters/GLTFExporter.js");
  const out = await new GLTFExporter().parseAsync(group, { binary: true });
  if (!(out instanceof ArrayBuffer)) throw new Error("GLB export returned JSON");
  return new Uint8Array(out);
}

export function starterManifest(m: StarterMap, file: string): MapManifest {
  return {
    name: m.name, description: m.description, tags: m.tags, model: file, spawns: m.spawns,
    environment: m.environment, ...(m.lights ? { lights: m.lights } : {}),
    author: "Apex Edit", license: "CC0-1.0", starter: m.id, version: STARTER_MAPS_VERSION,
  };
}

export interface InstallHooks {
  /** Make a PNG thumbnail for a written model file (the app renders it through the engine). */
  thumbnail?: (modelPath: string) => Promise<Uint8Array | null>;
  onProgress?: (done: number, total: number, name: string) => void;
}

/**
 * Generate and write every starter map that is missing or older than this version.
 * `installed` maps starter ids to the version already on disk. Returns the ids written.
 */
export async function installStarterMaps(libraryDir: string, installed: Map<string, number>, hooks: InstallHooks = {}, only?: StarterMapId[]): Promise<StarterMapId[]> {
  const todo = STARTER_MAPS.filter((s) => (!only || only.includes(s.id)) && (installed.get(s.id) ?? 0) < STARTER_MAPS_VERSION);
  const written: StarterMapId[] = [];
  for (const [i, s] of todo.entries()) {
    hooks.onProgress?.(i, todo.length, s.name);
    // Let the UI paint between maps; each build takes a moment.
    await new Promise((r) => setTimeout(r, 0));
    const m = buildStarterMap(s.id);
    const dir = joinPath(libraryDir, m.name);
    const file = `${m.id}.glb`;
    const glb = await exportGlb(m.group);
    await window.apex.writeBinaryFile(joinPath(dir, file), glb);
    await window.apex.writeTextFile(joinPath(dir, "map.json"), JSON.stringify(starterManifest(m, file), null, 2));
    try {
      const png = await hooks.thumbnail?.(joinPath(dir, file));
      if (png) await window.apex.writeBinaryFile(joinPath(dir, "thumbnail.png"), png);
    } catch { /* thumbnails are optional */ }
    disposeGroup(m.group);
    written.push(s.id);
  }
  hooks.onProgress?.(todo.length, todo.length, "");
  return written;
}

function disposeGroup(g: THREE.Object3D): void {
  g.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.dispose();
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) m.dispose();
  });
}
