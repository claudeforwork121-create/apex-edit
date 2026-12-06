/**
 * Tiling detail textures for the starter maps, generated from noise (so they are CC0 like the
 * maps themselves and need no downloads). Each kind gives a near-white albedo detail map that
 * multiplies the part's vertex colour, a normal map and a roughness map, all seamless.
 *
 * Outside a browser (unit tests) there's no canvas, and the maps build without textures.
 */
import * as THREE from "three";

export type TexKind = "sand" | "grass" | "asphalt" | "concrete" | "plaster" | "brick" | "bark" | "wood" | "rock" | "tile";

/** Metres covered by one repeat of each texture. */
export const TEX_SCALE: Record<TexKind, number> = {
  sand: 3, grass: 3, asphalt: 2.5, concrete: 3, plaster: 2, brick: 2.4, bark: 1.2, wood: 1.6, rock: 2.5, tile: 2.4,
};

/** Default texture for material keys used by the starter maps. */
export const TEX_FOR_MATERIAL: Record<string, TexKind> = {
  mud: "plaster", mudFloor: "sand", asphalt: "asphalt", roofTar: "asphalt", concrete: "concrete", curb: "concrete",
  outer: "concrete", brick: "brick", plaster: "plaster", ceiling: "plaster", bark: "bark", palmBark: "bark",
  logWall: "wood", wood: "wood", desk: "wood", floorTile: "tile", floor: "tile", rock: "rock",
};

/* ---------------------------- periodic noise ---------------------------- */

function hash(i: number, j: number, seed: number): number {
  let h = (i * 374761393 + j * 668265263 + seed * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Value noise that repeats every `period` lattice cells. */
function pnoise(x: number, y: number, period: number, seed: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
  const w = (i: number) => ((i % period) + period) % period;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = hash(w(xi), w(yi), seed), b = hash(w(xi + 1), w(yi), seed), c = hash(w(xi), w(yi + 1), seed), d = hash(w(xi + 1), w(yi + 1), seed);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

/** Seamless fBm over the unit square (u, v in [0, 1)), starting at `base` cells per tile. */
function fbm(u: number, v: number, base: number, octaves: number, seed: number): number {
  let sum = 0, amp = 1, norm = 0, p = base;
  for (let o = 0; o < octaves; o++) { sum += pnoise(u * p, v * p, p, seed + o * 31) * amp; norm += amp; amp *= 0.5; p *= 2; }
  return sum / norm;
}

interface Field { height: Float32Array; albedo: Float32Array; rough: Float32Array; normalStrength: number }

/** Height (0–1), albedo multiplier (around 0.9) and roughness multiplier for one texture kind. */
function field(kind: TexKind, N: number): Field {
  const height = new Float32Array(N * N), albedo = new Float32Array(N * N), rough = new Float32Array(N * N);
  let normalStrength = 2;
  const seed = [...kind].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) & 0xffff;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const u = x / N, v = y / N, i = y * N + x;
    let h = 0, a = 0.9, r = 1;
    switch (kind) {
      case "sand": {
        const warp = fbm(u, v, 4, 3, seed) * 0.6;
        const ripple = 0.5 + 0.5 * Math.sin((v * 9 + warp) * Math.PI * 2);
        const grain = fbm(u, v, 64, 3, seed + 5);
        h = ripple * 0.55 + grain * 0.45;
        a = 0.84 + grain * 0.1 + fbm(u, v, 3, 3, seed + 9) * 0.08;
        normalStrength = 1.4;
        break;
      }
      case "grass": {
        const clump = fbm(u, v, 6, 4, seed), blade = fbm(u, v, 96, 2, seed + 3);
        h = clump * 0.5 + blade * 0.5;
        a = 0.72 + clump * 0.2 + blade * 0.12;
        r = 0.95 + blade * 0.05;
        normalStrength = 2.5;
        break;
      }
      case "asphalt": {
        const g = fbm(u, v, 128, 2, seed), stone = hash(Math.floor(u * 180), Math.floor(v * 180), seed);
        const patch = fbm(u, v, 3, 3, seed + 2);
        h = g * 0.6 + (stone > 0.93 ? 0.4 : 0);
        a = 0.8 + g * 0.1 + (stone > 0.93 ? 0.12 : 0) + (patch - 0.5) * 0.1;
        r = 0.9 + g * 0.1;
        normalStrength = 3;
        break;
      }
      case "concrete": {
        const blot = fbm(u, v, 4, 4, seed), pore = fbm(u, v, 128, 2, seed + 1);
        const seam = Math.min(Math.abs(((v * 3) % 1) - 0.5) * 2, 1) > 0.985 ? 1 : 0;
        h = 0.6 + pore * 0.3 - seam * 0.4 - (pore < 0.2 ? 0.3 : 0);
        a = 0.82 + (blot - 0.5) * 0.16 + pore * 0.06 - seam * 0.1;
        r = 0.88 + blot * 0.12;
        normalStrength = 2;
        break;
      }
      case "plaster": {
        const bump = fbm(u, v, 8, 5, seed), stain = fbm(u, v, 2, 3, seed + 4);
        h = bump;
        a = 0.86 + (bump - 0.5) * 0.06 + (stain - 0.5) * 0.1;
        r = 0.92 + bump * 0.08;
        normalStrength = 1.6;
        break;
      }
      case "brick": {
        const rows = 10, cols = 4, row = Math.floor(v * rows), fv = v * rows - row;
        const off = row % 2 ? 0.5 / cols : 0, cu = ((u + off) % 1) * cols, col = Math.floor(cu), fu = cu - col;
        const mortar = fu < 0.035 || fu > 0.965 || fv < 0.08 || fv > 0.92;
        const tint = hash(col, row, seed), rough0 = fbm(u, v, 48, 3, seed + 6);
        h = mortar ? 0.15 + rough0 * 0.1 : 0.75 + rough0 * 0.25;
        a = mortar ? 1.0 : 0.72 + tint * 0.22 + (rough0 - 0.5) * 0.08;
        r = mortar ? 1 : 0.9;
        normalStrength = 3.5;
        break;
      }
      case "bark": {
        const groove = fbm(u * 1, v * 0.25, 12, 4, seed);
        const ridges = Math.pow(Math.abs(Math.sin((u * 14 + groove * 2) * Math.PI)), 0.6);
        h = ridges * 0.7 + fbm(u, v, 32, 2, seed + 2) * 0.3;
        a = 0.6 + ridges * 0.35;
        normalStrength = 4;
        break;
      }
      case "wood": {
        const planks = 6, p = Math.floor(u * planks), fu = u * planks - p;
        const seam = fu < 0.02 || fu > 0.98;
        const grain = Math.sin((v * 22 + fbm(u, v, 6, 3, seed + p) * 3 + p * 1.7) * Math.PI * 2) * 0.5 + 0.5;
        const tint = hash(p, 0, seed);
        h = seam ? 0.1 : 0.6 + grain * 0.2;
        a = seam ? 0.45 : 0.72 + tint * 0.18 + grain * 0.1;
        r = 0.9 + grain * 0.1;
        normalStrength = 2.2;
        break;
      }
      case "rock": {
        const f = fbm(u, v, 4, 6, seed), crack = Math.abs(fbm(u, v, 8, 3, seed + 3) - 0.5);
        h = f * 0.8 + (crack < 0.02 ? -0.3 : 0);
        a = 0.74 + f * 0.22 - (crack < 0.02 ? 0.15 : 0);
        normalStrength = 3;
        break;
      }
      case "tile": {
        const n = 4, tu = (u * n) % 1, tv = (v * n) % 1;
        const grout = tu < 0.03 || tu > 0.97 || tv < 0.03 || tv > 0.97;
        const tint = hash(Math.floor(u * n), Math.floor(v * n), seed), speck = fbm(u, v, 64, 2, seed + 1);
        h = grout ? 0.2 : 0.8;
        a = grout ? 0.7 : 0.86 + tint * 0.08 + speck * 0.05;
        r = grout ? 1 : 0.7;
        normalStrength = 2.5;
        break;
      }
    }
    height[i] = h; albedo[i] = a; rough[i] = r;
  }
  return { height, albedo, rough, normalStrength };
}

export interface TexturePixels { size: number; albedo: Uint8ClampedArray; normal: Uint8ClampedArray; rough: Uint8ClampedArray }

/** RGBA pixel data for a kind (seamless; normal map from the height field with wrap-around). */
export function texturePixels(kind: TexKind, size = 512): TexturePixels {
  const f = field(kind, size);
  const albedo = new Uint8ClampedArray(size * size * 4), normal = new Uint8ClampedArray(size * size * 4), rough = new Uint8ClampedArray(size * size * 4);
  const H = (x: number, y: number) => f.height[((y + size) % size) * size + ((x + size) % size)]!;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x, o = i * 4;
    const a = Math.round(Math.min(1, f.albedo[i]!) * 255);
    albedo[o] = albedo[o + 1] = albedo[o + 2] = a; albedo[o + 3] = 255;
    const dx = (H(x + 1, y) - H(x - 1, y)) * f.normalStrength, dy = (H(x, y + 1) - H(x, y - 1)) * f.normalStrength;
    const len = Math.hypot(dx, dy, 1);
    normal[o] = Math.round((-dx / len * 0.5 + 0.5) * 255);
    normal[o + 1] = Math.round((dy / len * 0.5 + 0.5) * 255); // OpenGL-style green (glTF)
    normal[o + 2] = Math.round((1 / len * 0.5 + 0.5) * 255);
    normal[o + 3] = 255;
    // glTF metallicRoughness: roughness in G, metalness in B (0).
    rough[o] = 0; rough[o + 1] = Math.round(Math.min(1, f.rough[i]!) * 255); rough[o + 2] = 0; rough[o + 3] = 255;
  }
  return { size, albedo, normal, rough };
}

export interface DetailTextures { map: THREE.Texture; normalMap: THREE.Texture; roughnessMap: THREE.Texture }
const cache = new Map<TexKind, DetailTextures | null>();

function canvasTexture(px: Uint8ClampedArray, size: number, srgb: boolean): THREE.Texture | null {
  const doc = (globalThis as { document?: Document }).document;
  if (!doc?.createElement) return null;
  const c = doc.createElement("canvas");
  c.width = c.height = size;
  const ctx = c.getContext("2d");
  if (!ctx) return null;
  ctx.putImageData(new ImageData(px as Uint8ClampedArray<ArrayBuffer>, size, size), 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Detail textures for a kind, or null where there's no canvas (tests). Cached per session. */
export function detailTextures(kind: TexKind): DetailTextures | null {
  if (cache.has(kind)) return cache.get(kind)!;
  const doc = (globalThis as { document?: Document }).document;
  if (!doc?.createElement) { cache.set(kind, null); return null; }
  const px = texturePixels(kind);
  const map = canvasTexture(px.albedo, px.size, true), normalMap = canvasTexture(px.normal, px.size, false), roughnessMap = canvasTexture(px.rough, px.size, false);
  const out = map && normalMap && roughnessMap ? { map, normalMap, roughnessMap } : null;
  cache.set(kind, out);
  return out;
}

/** World-projected UVs (metres / tile size), picking the plane each vertex's normal faces most. */
export function worldUvs(g: THREE.BufferGeometry, tileMetres: number): void {
  const pos = g.getAttribute("position"), nor = g.getAttribute("normal");
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const nx = Math.abs(nor.getX(i)), ny = Math.abs(nor.getY(i)), nz = Math.abs(nor.getZ(i));
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    let a: number, b: number;
    if (ny >= nx && ny >= nz) { a = x; b = z; } else if (nx >= nz) { a = z; b = y; } else { a = x; b = y; }
    uv[i * 2] = a / tileMetres; uv[i * 2 + 1] = b / tileMetres;
  }
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
}
