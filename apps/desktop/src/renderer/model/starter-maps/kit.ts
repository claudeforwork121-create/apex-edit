/**
 * A small builder for procedural level geometry. Parts are added under a transform stack,
 * tinted per part through vertex colours, and merged into one mesh per material, so a whole
 * map exports as a handful of draw calls.
 */
import { TEX_FOR_MATERIAL, TEX_SCALE, detailTextures, worldUvs, type TexKind } from "./textures";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

export type V3 = [number, number, number];
export type Rng = () => number;

/** Deterministic PRNG (mulberry32). */
export function rng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 2D value noise in [0, 1] with smooth interpolation (seeded lattice). */
export function noise2(seed: number): (x: number, y: number) => number {
  const hash = (i: number, j: number): number => {
    let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(seed, 2246822519);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const s = (t: number) => t * t * (3 - 2 * t);
  return (x, y) => {
    const i = Math.floor(x), j = Math.floor(y), fx = s(x - i), fy = s(y - j);
    const a = hash(i, j), b = hash(i + 1, j), c = hash(i, j + 1), d = hash(i + 1, j + 1);
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  };
}

/** Fractal sum of value noise, normalised to [0, 1]. */
export function fbm(seed: number, octaves = 4): (x: number, y: number) => number {
  const ns = Array.from({ length: octaves }, (_, i) => noise2(seed + i * 101));
  return (x, y) => {
    let sum = 0, amp = 1, norm = 0, f = 1;
    for (const n of ns) { sum += n(x * f, y * f) * amp; norm += amp; amp *= 0.5; f *= 2.03; }
    return sum / norm;
  };
}

export const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export interface MatSpec {
  /** sRGB hex. Vertex colours carry it (material colour stays white) so parts can vary. */
  color: number;
  roughness: number;
  metalness?: number;
  opacity?: number;
  emissive?: number;
  emissiveIntensity?: number;
  doubleSide?: boolean;
  /** Tiling detail texture; defaults by material key (TEX_FOR_MATERIAL), null for none. */
  texture?: TexKind | null;
}

export interface Spawn { name: string; position: V3; yawDeg: number }

const DEG = Math.PI / 180;
const tmpColor = new THREE.Color();

export class Kit {
  private groups = new Map<string, THREE.BufferGeometry[]>();
  private stack: THREE.Matrix4[] = [new THREE.Matrix4()];
  /** Separate, posable parts (doors): pivot matrix and their own geometry per material. */
  private readonly parts: { name: string; pivot: THREE.Matrix4; groups: Map<string, THREE.BufferGeometry[]> }[] = [];
  private readonly counters = new Map<string, number>();
  readonly rand: Rng;

  constructor(readonly name: string, readonly mats: Record<string, MatSpec>, seed: number) {
    this.rand = rng(seed);
  }

  get matrix(): THREE.Matrix4 { return this.stack[this.stack.length - 1]!; }

  /** Run `fn` with an extra local transform (translate, then yaw in degrees). */
  at(pos: V3, yawDeg: number, fn: () => void): void {
    const m = this.matrix.clone().multiply(new THREE.Matrix4().compose(new THREE.Vector3(...pos), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yawDeg * DEG), new THREE.Vector3(1, 1, 1)));
    this.stack.push(m);
    try { fn(); } finally { this.stack.pop(); }
  }

  /**
   * A separate part pivoting at `hinge` (local to the current transform), named for posing:
   * geometry added inside `fn` uses the same local coordinates as outside it, but ends up in its
   * own node whose origin is the hinge, so rotating the node about Y swings it like a door.
   */
  hinged(name: string, hinge: V3, fn: () => void): void {
    const pivot = this.matrix.clone().multiply(new THREE.Matrix4().makeTranslation(hinge[0], hinge[1], hinge[2]));
    const part = { name, pivot, groups: new Map<string, THREE.BufferGeometry[]>() };
    const [groups, stack] = [this.groups, this.stack];
    this.groups = part.groups;
    this.stack = [new THREE.Matrix4().makeTranslation(-hinge[0], -hinge[1], -hinge[2])];
    try { fn(); } finally { this.groups = groups; this.stack = stack; }
    this.parts.push(part);
  }

  /** "Door 1", "Door 2", … */
  nextName(prefix: string): string {
    const n = (this.counters.get(prefix) ?? 0) + 1;
    this.counters.set(prefix, n);
    return `${prefix} ${n}`;
  }

  /**
   * A closed door leaf in a wall opening, in wall-local coordinates (wall along X, centred on
   * z = 0, `t` thick): hinged on its left edge, flush with the wall's front face. Pose its
   * rotation Y (about ±90°) to open it.
   */
  door(mat: string, c: number, w: number, h: number, t: number): void {
    const zf = t / 2 - 0.03;
    this.hinged(this.nextName("Door"), [c - w / 2 + 0.02, 0, zf], () => {
      this.box(mat, [w - 0.04, h - 0.03, 0.045], [c, (h - 0.03) / 2, zf - 0.0225], 0, { jitter: 0.08 });
      this.box(mat, [0.03, 0.03, 0.12], [c + w / 2 - 0.12, 1.0, zf - 0.02], 0, { jitter: 0, color: 0x2a2a2a }); // handle (one mesh per door)
    });
  }

  /**
   * Add a geometry with a local matrix. `color` overrides the material's colour for this part;
   * `jitter` varies its brightness (0.06 = ±6 %) so repeated parts don't look cloned.
   */
  add(mat: string, geo: THREE.BufferGeometry, local?: THREE.Matrix4, opts: { color?: number | THREE.Color; jitter?: number } = {}): void {
    const spec = this.mats[mat];
    if (!spec) throw new Error(`unknown material ${mat}`);
    const g = geo.index ? geo : withIndex(geo);
    g.applyMatrix4(local ? this.matrix.clone().multiply(local) : this.matrix);
    if (!g.getAttribute("color")) {
      const base = opts.color instanceof THREE.Color ? opts.color.clone() : tmpColor.set(opts.color ?? spec.color).clone();
      const j = opts.jitter ?? 0.06;
      base.multiplyScalar(1 + (this.rand() * 2 - 1) * j);
      const n = g.getAttribute("position").count;
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = base.r; arr[i * 3 + 1] = base.g; arr[i * 3 + 2] = base.b; }
      g.setAttribute("color", new THREE.BufferAttribute(arr, 3));
    }
    keepStandardAttributes(g);
    let list = this.groups.get(mat);
    if (!list) this.groups.set(mat, (list = []));
    list.push(g);
  }

  /** Box by centre and size, with optional yaw (degrees) and pitch/roll. */
  box(mat: string, size: V3, centre: V3, yawDeg = 0, opts: { color?: number | THREE.Color; jitter?: number; pitchDeg?: number; rollDeg?: number } = {}): void {
    const m = compose(centre, [opts.pitchDeg ?? 0, yawDeg, opts.rollDeg ?? 0]);
    this.add(mat, new THREE.BoxGeometry(size[0], size[1], size[2]), m, opts);
  }

  /** Vertical cylinder standing on `base` (y = bottom). */
  cylinder(mat: string, rTop: number, rBottom: number, h: number, base: V3, segs = 10, opts: { color?: number | THREE.Color; jitter?: number; open?: boolean } = {}): void {
    const g = new THREE.CylinderGeometry(rTop, rBottom, h, segs, 1, opts.open ?? false);
    this.add(mat, g, compose([base[0], base[1] + h / 2, base[2]], [0, 0, 0]), opts);
  }

  /**
   * A straight wall along local X centred at the origin, `len` long, `h` high, `t` thick,
   * with rectangular openings (doors and windows) cut out by splitting it into boxes.
   */
  wall(mat: string, len: number, h: number, t: number, openings: { c: number; w: number; y0: number; y1: number }[] = [], y = 0): void {
    const ops = [...openings].sort((a, b) => a.c - b.c);
    let cursor = -len / 2;
    const seg = (x0: number, x1: number, b: number, top: number) => {
      if (x1 - x0 < 1e-3 || top - b < 1e-3) return;
      this.box(mat, [x1 - x0, top - b, t], [(x0 + x1) / 2, y + (b + top) / 2, 0], 0, { jitter: 0.02 });
    };
    for (const o of ops) {
      const a = Math.max(cursor, o.c - o.w / 2), b = Math.min(len / 2, o.c + o.w / 2);
      seg(cursor, a, 0, h);
      seg(a, b, 0, o.y0);
      seg(a, b, o.y1, h);
      cursor = b;
    }
    seg(cursor, len / 2, 0, h);
  }

  /** Heightfield terrain centred on the origin, coloured per vertex. */
  terrain(mat: string, size: [number, number], segs: [number, number], height: (x: number, z: number) => number, color: (x: number, z: number, h: number, slope: number) => THREE.Color): void {
    const g = new THREE.PlaneGeometry(size[0], size[1], segs[0], segs[1]);
    g.rotateX(-Math.PI / 2);
    const pos = g.getAttribute("position") as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) pos.setY(i, height(pos.getX(i), pos.getZ(i)));
    g.computeVertexNormals();
    const nrm = g.getAttribute("normal") as THREE.BufferAttribute;
    const col = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const c = color(pos.getX(i), pos.getZ(i), pos.getY(i), 1 - nrm.getY(i));
      col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
    }
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    this.add(mat, g, new THREE.Matrix4());
  }

  /** A lumpy faceted rock (displacement keyed on position, so shared corners stay closed). */
  rock(mat: string, centre: V3, size: V3, yawDeg = 0, color?: number): void {
    const g = new THREE.IcosahedronGeometry(1, 1);
    const pos = g.getAttribute("position") as THREE.BufferAttribute;
    const seed = this.rand() * 1000;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const h = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719 + seed) * 43758.5453;
      const k = 0.78 + 0.32 * (h - Math.floor(h));
      pos.setXYZ(i, x * k, y * k, z * k);
    }
    g.computeVertexNormals();
    this.add(mat, g, compose(centre, [0, yawDeg, 0], size), color !== undefined ? { color, jitter: 0.12 } : { jitter: 0.12 });
  }

  triangleCount(): number {
    let n = 0;
    for (const groups of [this.groups, ...this.parts.map((p) => p.groups)]) for (const list of groups.values()) for (const g of list) n += (g.index?.count ?? 0) / 3;
    return n;
  }

  /** Merge everything into one mesh per material; each hinged part becomes its own named node. */
  build(): THREE.Group {
    const root = this.buildGroups(this.groups, new Map());
    root.name = this.name;
    return root;
  }

  private buildGroups(groups: Map<string, THREE.BufferGeometry[]>, mats: Map<string, THREE.MeshStandardMaterial>): THREE.Group {
    const root = new THREE.Group();
    const addParts = groups === this.groups;
    for (const [key, list] of groups) {
      if (!list.length) continue;
      const merged = mergeGeometries(list, false);
      if (!merged) throw new Error(`could not merge ${key}`);
      merged.computeBoundingBox();
      merged.computeBoundingSphere();
      const spec = this.mats[key]!;
      const shared = mats.get(key);
      if (shared) { const mesh = new THREE.Mesh(merged, shared); mesh.name = key; if (shared.map) worldUvs(merged, TEX_SCALE[(spec.texture ?? TEX_FOR_MATERIAL[key]) as TexKind]); root.add(mesh); continue; }
      const m = new THREE.MeshStandardMaterial({
        name: key, color: 0xffffff, vertexColors: true, roughness: spec.roughness, metalness: spec.metalness ?? 0,
        side: spec.doubleSide ? THREE.DoubleSide : THREE.FrontSide,
      });
      if (spec.opacity !== undefined && spec.opacity < 1) { m.transparent = true; m.opacity = spec.opacity; m.depthWrite = false; }
      if (spec.emissive !== undefined) { m.emissive = new THREE.Color(spec.emissive); m.emissiveIntensity = spec.emissiveIntensity ?? 1; }
      const kind = spec.texture === null ? undefined : spec.texture ?? TEX_FOR_MATERIAL[key];
      const tex = kind ? detailTextures(kind) : null;
      if (kind && tex) {
        worldUvs(merged, TEX_SCALE[kind]);
        m.map = tex.map; m.normalMap = tex.normalMap; m.roughnessMap = tex.roughnessMap;
      }
      mats.set(key, m);
      const mesh = new THREE.Mesh(merged, m);
      mesh.name = key;
      root.add(mesh);
    }
    // Posable parts after the merged meshes, each its own node at its hinge.
    if (addParts) for (const p of this.parts) {
      const node = this.buildGroups(p.groups, mats);
      node.name = p.name;
      node.userData.hinge = true;
      p.pivot.decompose(node.position, node.quaternion, node.scale);
      for (const c of node.children) c.name = `${p.name} ${c.name}`;
      root.add(node);
    }
    return root;
  }
}

export function compose(pos: V3, eulerDeg: V3 = [0, 0, 0], scale: V3 = [1, 1, 1]): THREE.Matrix4 {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(...pos),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(eulerDeg[0] * DEG, eulerDeg[1] * DEG, eulerDeg[2] * DEG, "YXZ")),
    new THREE.Vector3(...scale),
  );
}

function withIndex(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.getAttribute("position").count;
  const idx = new (n > 65535 ? Uint32Array : Uint16Array)(n);
  for (let i = 0; i < n; i++) idx[i] = i;
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
}

/** Every part needs the same attribute set to merge: position, normal, uv, color. */
function keepStandardAttributes(g: THREE.BufferGeometry): void {
  for (const name of Object.keys(g.attributes)) if (!["position", "normal", "uv", "color"].includes(name)) g.deleteAttribute(name);
  if (!g.getAttribute("normal")) g.computeVertexNormals();
  if (!g.getAttribute("uv")) g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(g.getAttribute("position").count * 2), 2));
  g.morphAttributes = {};
  g.clearGroups();
}
