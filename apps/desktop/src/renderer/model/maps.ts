/**
 * Map library: map folders on disk (a model file plus an optional map.json with name, tags,
 * spawn points, a suggested look and practical lights), search and tag filtering, placing a
 * map in a scene, and ground snapping maths.
 */
import type { Color, EmptyObject, LightObject, MapFolderScan, MediaAsset, ModelObject, ObjectWorldPose, Scene3D, Vec3 } from "@apex/contract";
import { constant, evaluate } from "@apex/contract";
import { newEmpty, newId, newModelObject, transform3D } from "./factory";

export interface MapSpawn { name: string; position: Vec3; yawDeg: number }
export interface MapLight { name: string; position: Vec3; color: [number, number, number]; intensity: number; range: number }

export interface MapManifest {
  name: string;
  description?: string;
  tags: string[];
  /** Model file inside the folder, or an absolute path for maps imported in place. */
  model?: string;
  spawns?: MapSpawn[];
  /** Suggested look: background colour (linear RGB) and fog distances in metres. */
  environment?: { background?: [number, number, number]; fog?: { near: number; far: number } };
  lights?: MapLight[];
  author?: string;
  license?: string;
  /** Starter map id and generator version, for maps Apex Edit made. */
  starter?: string;
  version?: number;
}

export interface MapEntry {
  dir: string;
  root: string;
  name: string;
  description: string;
  tags: string[];
  modelPath: string | null;
  sizeBytes: number;
  thumbnail: string | null;
  spawns: MapSpawn[];
  manifest: MapManifest;
  hasManifest: boolean;
  starter: string | null;
  mtimeMs: number;
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isVec3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(isNum);
const str = (v: unknown, max = 400): string | undefined => (typeof v === "string" ? v.slice(0, max) : undefined);

/** Parse and validate a map.json. Unknown or malformed fields are dropped, never thrown. */
export function parseManifest(text: string | null, fallbackName: string): MapManifest {
  let raw: Record<string, unknown> = {};
  if (text) { try { const v = JSON.parse(text) as unknown; if (v && typeof v === "object" && !Array.isArray(v)) raw = v as Record<string, unknown>; } catch { /* ignore */ } }
  const m: MapManifest = { name: str(raw.name, 120)?.trim() || fallbackName, tags: normalizeTags(Array.isArray(raw.tags) ? raw.tags.filter((t): t is string => typeof t === "string") : []) };
  const d = str(raw.description, 2000); if (d) m.description = d;
  const model = str(raw.model, 2000); if (model) m.model = model;
  for (const k of ["author", "license", "starter"] as const) { const v = str(raw[k], 200); if (v) m[k] = v; }
  if (isNum(raw.version)) m.version = raw.version;
  if (Array.isArray(raw.spawns)) {
    m.spawns = raw.spawns.flatMap((s): MapSpawn[] => {
      const o = s as Record<string, unknown>;
      return o && isVec3(o.position) ? [{ name: str(o.name, 120) || "Spawn", position: o.position, yawDeg: isNum(o.yawDeg) ? o.yawDeg : 0 }] : [];
    }).slice(0, 200);
  }
  const env = raw.environment as Record<string, unknown> | undefined;
  if (env && typeof env === "object") {
    m.environment = {};
    if (isVec3(env.background)) m.environment.background = env.background;
    const fog = env.fog as Record<string, unknown> | undefined;
    if (fog && isNum(fog.near) && isNum(fog.far) && fog.far > fog.near) m.environment.fog = { near: fog.near, far: fog.far };
  }
  if (Array.isArray(raw.lights)) {
    m.lights = raw.lights.flatMap((l): MapLight[] => {
      const o = l as Record<string, unknown>;
      return o && isVec3(o.position) ? [{ name: str(o.name, 120) || "Light", position: o.position, color: isVec3(o.color) ? o.color : [1, 1, 1], intensity: isNum(o.intensity) ? o.intensity : 20, range: isNum(o.range) ? o.range : 0 }] : [];
    }).slice(0, 64);
  }
  return m;
}

/** Lower-case, trimmed, unique, sorted. */
export function normalizeTags(tags: string[]): string[] {
  return [...new Set(tags.map((t) => t.trim().toLowerCase().replace(/\s+/g, " ")).filter((t) => t && t.length <= 40))].sort();
}

export const sep = (dir: string) => (dir.includes("\\") && !dir.includes("/") ? "\\" : "/");
export const joinPath = (dir: string, name: string) => (dir.endsWith("/") || dir.endsWith("\\") ? dir + name : dir + sep(dir) + name);
export const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;
const isAbsolute = (p: string) => p.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith("\\\\");

export function entryFromScan(s: MapFolderScan): MapEntry {
  const folder = baseName(s.dir);
  const manifest = parseManifest(s.manifest, folder);
  let modelPath: string | null = null, sizeBytes = 0;
  if (manifest.model) {
    modelPath = isAbsolute(manifest.model) ? manifest.model : joinPath(s.dir, manifest.model);
    sizeBytes = s.models.find((m) => m.path === modelPath)?.size ?? 0;
  } else if (s.models[0]) {
    modelPath = s.models[0].path; sizeBytes = s.models[0].size;
  }
  return {
    dir: s.dir, root: s.root, name: manifest.name, description: manifest.description ?? "", tags: manifest.tags,
    modelPath, sizeBytes, thumbnail: s.thumbnail, spawns: manifest.spawns ?? [], manifest, hasManifest: s.manifest !== null,
    starter: manifest.starter ?? null, mtimeMs: s.mtimeMs,
  };
}

/** Every tag in the library with how many maps carry it, most used first. */
export function tagCounts(entries: MapEntry[]): { tag: string; count: number }[] {
  const n = new Map<string, number>();
  for (const e of entries) for (const t of e.tags) n.set(t, (n.get(t) ?? 0) + 1);
  return [...n].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/**
 * Search: every word must match the name, a tag or the description (prefix match on words);
 * every selected tag must be present. Name matches rank first.
 */
export function filterMaps(entries: MapEntry[], query: string, tags: string[] = []): MapEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const scored: { e: MapEntry; score: number }[] = [];
  for (const e of entries) {
    if (tags.some((t) => !e.tags.includes(t))) continue;
    const name = e.name.toLowerCase(), desc = e.description.toLowerCase();
    let score = 0, ok = true;
    for (const w of words) {
      if (name.includes(w)) score += 3;
      else if (e.tags.some((t) => t.startsWith(w))) score += 2;
      else if (desc.split(/[^a-z0-9]+/).some((x) => x.startsWith(w))) score += 1;
      else { ok = false; break; }
    }
    if (ok) scored.push({ e, score });
  }
  return scored.sort((a, b) => b.score - a.score || a.e.name.localeCompare(b.e.name)).map((x) => x.e);
}

/** The model object for a map: locked, static, shadows on. */
export function newMapObject(asset: MediaAsset, entry: Pick<MapEntry, "name">): ModelObject {
  const o = newModelObject(asset);
  o.name = entry.name;
  o.isMap = true;
  o.locked = true;
  o.castShadow = true;
  o.receiveShadow = true;
  delete o.animation;
  delete o.explode;
  return o;
}

/**
 * Add a map to a scene (call inside an `apply` draft): the map object, a group of its practical
 * lights, the suggested background and fog, and the built-in ground plane turned off because
 * the map brings its own ground. Returns the new object ids.
 */
export function placeMapInScene(sc: Scene3D, asset: MediaAsset, entry: Pick<MapEntry, "name" | "manifest">): { mapId: string; lightIds: string[] } {
  const map = newMapObject(asset, entry);
  sc.objects.push(map);
  const lightIds: string[] = [];
  const env = entry.manifest.environment;
  if (env?.background && sc.environment.background.type === "color") sc.environment.background = { type: "color", color: [...env.background, 1] as Color };
  if (env?.fog) sc.environment.fog = { color: [...(env.background ?? [0.6, 0.65, 0.7]), 1] as Color, near: env.fog.near / sc.unitScale, far: env.fog.far / sc.unitScale };
  sc.environment.groundPlane.enabled = false;
  const lights = entry.manifest.lights ?? [];
  if (lights.length) {
    const group: EmptyObject = { ...newEmpty(`${entry.name} lights`), parentId: map.id };
    sc.objects.push(group);
    for (const l of lights) {
      const o: LightObject = {
        id: newId(), kind: "light", name: l.name, lightType: "point", parentId: group.id,
        transform: transform3D(l.position), visible: constant(true), locked: false,
        color: constant<Color>([...l.color, 1] as Color), intensity: constant(l.intensity), range: constant(l.range), castShadow: false,
      };
      sc.objects.push(o);
      lightIds.push(o.id);
    }
  }
  return { mapId: map.id, lightIds };
}

/* ------------------------------ ground snapping ------------------------------ */

/** Eye height used when snapping cameras to the ground, in metres. */
export const CAMERA_EYE_HEIGHT = 1.7;
/** How far above an object's feet the downward ray starts, so it lands on the floor it stands on, not the roof above. */
export const SNAP_STEP_UP = 0.6;

/**
 * Where the ray starts for an object: just above its feet (models: bottom of the posed bounds)
 * or its origin. Returns the start point and the current "feet" height.
 */
export function snapProbe(kind: "model" | "camera" | "light" | "empty", pose: ObjectWorldPose, unitScale: number): { from: Vec3; feetY: number } {
  const feetY = kind === "model" && pose.bounds ? pose.bounds.min[1] : pose.position[1];
  const up = (kind === "camera" ? 0.2 : SNAP_STEP_UP) / unitScale;
  return { from: [pose.position[0], feetY + up, pose.position[2]], feetY };
}

/** Vertical move (world units) that puts an object on a surface at `hitY`. Cameras sit at eye height. */
export function snapDelta(kind: "model" | "camera" | "light" | "empty", feetY: number, hitY: number, unitScale: number): number {
  const target = kind === "camera" ? hitY + CAMERA_EYE_HEIGHT / unitScale : hitY;
  return target - feetY;
}

/**
 * A spawn point in world space: the map object's transform (scale, XYZ rotation in degrees,
 * translation) applied to the spawn's map-local position; yaw adds the map's yaw.
 */
export function spawnToWorld(map: ModelObject, spawn: MapSpawn, t: number): { position: Vec3; yawDeg: number } {
  const p = evaluate(map.transform.position, t), r = evaluate(map.transform.rotation, t), s = evaluate(map.transform.scale, t);
  let v: Vec3 = [spawn.position[0] * s[0], spawn.position[1] * s[1], spawn.position[2] * s[2]];
  const D = Math.PI / 180;
  // Three.js "XYZ" Euler: R = Rx · Ry · Rz, applied to the vector as Rx(Ry(Rz v)).
  const rz = r[2] * D, ry = r[1] * D, rx = r[0] * D;
  v = [v[0] * Math.cos(rz) - v[1] * Math.sin(rz), v[0] * Math.sin(rz) + v[1] * Math.cos(rz), v[2]];
  v = [v[0] * Math.cos(ry) + v[2] * Math.sin(ry), v[1], -v[0] * Math.sin(ry) + v[2] * Math.cos(ry)];
  v = [v[0], v[1] * Math.cos(rx) - v[2] * Math.sin(rx), v[1] * Math.sin(rx) + v[2] * Math.cos(rx)];
  return { position: [v[0] + p[0], v[1] + p[1], v[2] + p[2]], yawDeg: spawn.yawDeg + r[1] };
}
