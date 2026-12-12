/**
 * The built-in mannequin: an original, human-proportioned artist's mannequin made entirely in
 * code (no outside files). Rigid shells per body part on a Mixamo-named skeleton with full
 * fingers, so every vertex follows exactly one bone (clean weights, no candy-wrapper twisting),
 * rounded ends that hide the joints as they bend, and face shapes for the jaw and blinks.
 *
 * Proportions follow standard anthropometric ratios of standing height. `height` scales the
 * whole figure (1.5–2.1 m); `build` (0 slim … 1 broad) widens shoulders and hips and thickens
 * the shells. Pure data: the editor turns it into a skinned mesh and a .glb.
 */
import type { Vec3 } from "./project";
import type { RigBone } from "./retarget";

export interface MannequinParams {
  /** Standing height in metres, 1.5–2.1 (default 1.8). */
  height?: number;
  /** 0 slim … 0.5 average … 1 broad (default 0.5). */
  build?: number;
}
export const MANNEQUIN_HEIGHT_RANGE: readonly [number, number] = [1.5, 2.1];
export const MANNEQUIN_SHAPES = ["jawOpen", "eyeBlinkLeft", "eyeBlinkRight"] as const;

/** Materials: 0 body shells, 1 joint balls, 2 eyes. */
export interface MannequinData {
  params: Required<MannequinParams>;
  /** Rest skeleton (T-pose, facing +Z, Y up, metres; rest rotations are identity). */
  bones: RigBone[];
  positions: number[];
  indices: number[];
  /** Four influences per vertex (all but the first are zero: each vertex follows one bone). */
  skinIndex: number[];
  skinWeight: number[];
  /** Index ranges per material. */
  groups: { start: number; count: number; material: 0 | 1 | 2 }[];
  /** Shape keys as position deltas (same vertex order). */
  morphs: { name: (typeof MANNEQUIN_SHAPES)[number]; deltas: number[] }[];
}

const FINGERS = ["Thumb", "Index", "Middle", "Ring", "Pinky"] as const;

/** Clamp the parameters to their ranges. */
export function mannequinParams(p: MannequinParams = {}): Required<MannequinParams> {
  const h = Number.isFinite(p.height) ? p.height! : 1.8; const b = Number.isFinite(p.build) ? p.build! : 0.5;
  return { height: Math.min(MANNEQUIN_HEIGHT_RANGE[1], Math.max(MANNEQUIN_HEIGHT_RANGE[0], h)), build: Math.min(1, Math.max(0, b)) };
}

/** File-safe id for a parameter set, e.g. "h180-b50". */
export const mannequinKey = (p: MannequinParams) => { const q = mannequinParams(p); return `h${Math.round(q.height * 100)}-b${Math.round(q.build * 100)}`; };
/** Reads a key back from a file name ("…mannequin-h180-b50…"), or null. */
export function parseMannequinKey(s: string): Required<MannequinParams> | null {
  const m = /mannequin-h(\d{3})-b(\d{1,3})/i.exec(s);
  return m ? mannequinParams({ height: Number(m[1]) / 100, build: Number(m[2]) / 100 }) : null;
}

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec3): Vec3 => { const l = Math.hypot(a[0], a[1], a[2]); return l > 1e-12 ? mul(a, 1 / l) : [0, 0, 0]; };

export function buildMannequin(p: MannequinParams = {}): MannequinData {
  const params = mannequinParams(p);
  const H = params.height, B = params.build;
  const g = 0.82 + 0.36 * B; // shell thickness
  const wide = 0.94 + 0.12 * B; // shoulder and hip width
  // ---- skeleton (world joint positions)
  const J = new Map<string, { parent?: string; at: Vec3 }>();
  const joint = (name: string, parent: string | undefined, at: Vec3) => { J.set(name, { parent, at: mul(at, H) }); };
  joint("Hips", undefined, [0, 0.555, 0]);
  joint("Spine", "Hips", [0, 0.6, 0]);
  joint("Spine1", "Spine", [0, 0.655, 0]);
  joint("Spine2", "Spine1", [0, 0.715, 0]);
  joint("Neck", "Spine2", [0, 0.822, -0.004]);
  joint("Head", "Neck", [0, 0.87, 0]);
  joint("HeadTop_End", "Head", [0, 1.0, 0]);
  for (const [S, x] of [["Left", 1], ["Right", -1]] as const) {
    joint(`${S}Eye`, "Head", [0.02 * x, 0.934, 0.0635]);
    joint(`${S}Shoulder`, "Spine2", [0.025 * x, 0.8, -0.004]);
    const arm: Vec3 = [0.105 * wide * x, 0.805, -0.006];
    joint(`${S}Arm`, `${S}Shoulder`, arm);
    const fore = add(arm, [0.162 * x, 0, 0]); joint(`${S}ForeArm`, `${S}Arm`, fore);
    const hand = add(fore, [0.136 * x, 0, 0]); joint(`${S}Hand`, `${S}ForeArm`, hand);
    // Palms down, thumbs forward (+Z).
    const fingers: Record<(typeof FINGERS)[number], { base: Vec3; dir: Vec3; lens: [number, number, number] }> = {
      Thumb: { base: add(hand, [0.012 * x, -0.006, 0.014]), dir: norm([0.62 * x, -0.12, 0.78]), lens: [0.022, 0.018, 0.014] },
      Index: { base: add(hand, [0.05 * x, 0, 0.016]), dir: [x, 0, 0.04], lens: [0.022, 0.014, 0.011] },
      Middle: { base: add(hand, [0.052 * x, 0, 0.005]), dir: [x, 0, 0], lens: [0.025, 0.016, 0.012] },
      Ring: { base: add(hand, [0.05 * x, 0, -0.006]), dir: [x, 0, -0.03], lens: [0.023, 0.015, 0.011] },
      Pinky: { base: add(hand, [0.046 * x, -0.001, -0.016]), dir: [x, 0, -0.08], lens: [0.017, 0.011, 0.01] },
    };
    for (const f of FINGERS) {
      const { base, dir, lens } = fingers[f]; const d = norm(dir);
      let at = base; let parent = `${S}Hand`;
      for (let i = 1; i <= 4; i++) {
        const name = `${S}Hand${f}${i}`; joint(name, parent, at); parent = name;
        if (i < 4) at = add(at, mul(d, lens[i - 1]!));
      }
    }
    const hip: Vec3 = [0.05 * wide * x, 0.53, 0];
    joint(`${S}UpLeg`, "Hips", hip);
    joint(`${S}Leg`, `${S}UpLeg`, [0.052 * x, 0.285, 0.004]);
    joint(`${S}Foot`, `${S}Leg`, [0.054 * x, 0.04, -0.006]);
    joint(`${S}ToeBase`, `${S}Foot`, [0.056 * x, 0.009, 0.078]);
    joint(`${S}Toe_End`, `${S}ToeBase`, [0.056 * x, 0.009, 0.112]);
  }
  const names = [...J.keys()];
  const index = new Map(names.map((n, i) => [n, i] as const));
  const bones: RigBone[] = names.map((n) => { const j = J.get(n)!; const pAt = j.parent ? J.get(j.parent)!.at : ([0, 0, 0] as Vec3); return { name: n, ...(j.parent ? { parent: j.parent } : {}), pos: sub(j.at, pAt).map((v) => Math.round(v * 1e6) / 1e6) as Vec3, rot: [0, 0, 0, 1] }; });
  const at = (n: string) => J.get(n)!.at;

  // ---- mesh
  const positions: number[] = []; const skinIndex: number[] = []; const skinWeight: number[] = [];
  const tris: [number[], number[], number[]] = [[], [], []];
  const tags: string[] = []; // which part each vertex belongs to (for shape keys)
  /**
   * A shell around the segment A→B with an elliptical cross-section (radius `r0` at A, `r1` at B,
   * along axes `u` and `v`) and rounded ends.
   */
  const shell = (bone: string, mat: 0 | 1 | 2, A: Vec3, Bp: Vec3, u0: Vec3, r0: [number, number], r1: [number, number], tag = "", segs = 16, capRings = 5, bodyRings = 4) => {
    let ax = sub(Bp, A); let L = Math.hypot(ax[0], ax[1], ax[2]);
    const z = L > 1e-9 ? mul(ax, 1 / L) : ([0, 1, 0] as Vec3); if (L <= 1e-9) { L = 0; ax = [0, 0, 0]; }
    const u = norm(sub(u0, mul(z, dot(u0, z)))); const v = cross(z, u);
    const bi = index.get(bone)!; const first = positions.length / 3;
    const c0 = Math.min(r0[0], r0[1]), c1 = Math.min(r1[0], r1[1]);
    const rings: { s: number; ru: number; rv: number }[] = [];
    for (let k = 0; k <= capRings; k++) { const ph = (Math.PI / 2) * (k / capRings); const f = Math.sin(ph); rings.push({ s: -c0 * Math.cos(ph), ru: r0[0] * f, rv: r0[1] * f }); }
    for (let k = 1; k < bodyRings; k++) { const t = k / bodyRings; rings.push({ s: L * t, ru: r0[0] + (r1[0] - r0[0]) * t, rv: r0[1] + (r1[1] - r0[1]) * t }); }
    for (let k = 0; k <= capRings; k++) { const ph = (Math.PI / 2) * (k / capRings); const f = Math.cos(ph); rings.push({ s: L + c1 * Math.sin(ph), ru: r1[0] * f, rv: r1[1] * f }); }
    for (const r of rings) for (let j = 0; j < segs; j++) {
      const th = (2 * Math.PI * j) / segs;
      const q = add(add(A, mul(z, r.s)), add(mul(u, r.ru * Math.cos(th)), mul(v, r.rv * Math.sin(th))));
      positions.push(q[0], q[1], q[2]); skinIndex.push(bi, 0, 0, 0); skinWeight.push(1, 0, 0, 0); tags.push(tag);
    }
    const out = tris[mat];
    for (let i = 0; i < rings.length - 1; i++) for (let j = 0; j < segs; j++) {
      const a = first + i * segs + j, b = first + i * segs + ((j + 1) % segs), c = a + segs, d = b + segs;
      out.push(a, b, c, b, d, c);
    }
  };
  const X: Vec3 = [1, 0, 0], Y: Vec3 = [0, 1, 0], Z: Vec3 = [0, 0, 1];
  // Torso: pelvis, belly, ribs, chest.
  shell("Hips", 0, [0, 0.5 * H, 0.002 * H], [0, 0.6 * H, 0], X, [0.09 * H * wide * g, 0.064 * H * g], [0.082 * H * g, 0.056 * H * g]);
  shell("Spine", 0, [0, 0.6 * H, 0], [0, 0.66 * H, 0.002 * H], X, [0.079 * H * g, 0.055 * H * g], [0.084 * H * g, 0.058 * H * g]);
  shell("Spine1", 0, [0, 0.658 * H, 0.002 * H], [0, 0.72 * H, 0.004 * H], X, [0.087 * H * g, 0.06 * H * g], [0.096 * H * g * wide, 0.066 * H * g]);
  shell("Spine2", 0, [0, 0.718 * H, 0.004 * H], [0, 0.787 * H, -0.002 * H], X, [0.1 * H * g * wide, 0.068 * H * g], [0.088 * H * g * wide, 0.058 * H * g]);
  shell("Neck", 1, add(at("Neck"), [0, -0.012 * H, 0]), add(at("Head"), [0, 0.004 * H, 0]), X, [0.027 * H * g, 0.027 * H * g], [0.024 * H * g, 0.025 * H * g]);
  // Head: an egg, its lower front is the jaw.
  const headC: Vec3 = [0, 0.932 * H, 0.008 * H];
  shell("Head", 0, add(headC, [0, -0.012 * H, 0]), add(headC, [0, 0.012 * H, 0]), X, [0.056 * H, 0.062 * H], [0.054 * H, 0.06 * H], "head", 24, 10, 2);
  for (const S of ["Left", "Right"] as const) shell(`${S}Eye`, 2, add(at(`${S}Eye`), [0, -1e-5, 0]), add(at(`${S}Eye`), [0, 1e-5, 0]), X, [0.0085 * H, 0.0085 * H], [0.0085 * H, 0.0085 * H], `eye${S}`, 12, 6, 1);
  for (const [S, x] of [["Left", 1], ["Right", -1]] as const) {
    const sx = (v: Vec3): Vec3 => [v[0] * x, v[1], v[2]];
    // Arm.
    shell(`${S}Arm`, 1, at(`${S}Arm`), add(at(`${S}Arm`), sx([0.001 * H, 0, 0])), Y, [0.034 * H * g, 0.034 * H * g], [0.034 * H * g, 0.034 * H * g], "", 16, 6, 1);
    shell(`${S}Arm`, 0, add(at(`${S}Arm`), sx([0.02 * H, 0, 0])), at(`${S}ForeArm`), Z, [0.031 * H * g, 0.029 * H * g], [0.023 * H * g, 0.022 * H * g]);
    shell(`${S}ForeArm`, 1, at(`${S}ForeArm`), add(at(`${S}ForeArm`), sx([0.001 * H, 0, 0])), Y, [0.022 * H * g, 0.022 * H * g], [0.022 * H * g, 0.022 * H * g], "", 14, 5, 1);
    shell(`${S}ForeArm`, 0, add(at(`${S}ForeArm`), sx([0.016 * H, 0, 0])), add(at(`${S}Hand`), sx([-0.008 * H, 0, 0])), Z, [0.024 * H * g, 0.021 * H * g], [0.019 * H * g, 0.014 * H * g]);
    shell(`${S}Hand`, 1, at(`${S}Hand`), add(at(`${S}Hand`), sx([0.001 * H, 0, 0])), Y, [0.014 * H, 0.014 * H], [0.014 * H, 0.014 * H], "", 12, 4, 1);
    shell(`${S}Hand`, 0, add(at(`${S}Hand`), sx([0.01 * H, -0.001 * H, 0])), add(at(`${S}Hand`), sx([0.044 * H, -0.001 * H, 0])), Z, [0.021 * H, 0.009 * H], [0.024 * H, 0.008 * H]);
    for (const f of FINGERS) {
      const r = f === "Thumb" ? 0.0058 : f === "Pinky" ? 0.0042 : 0.0048;
      for (let i = 1; i <= 3; i++) {
        const a = at(`${S}Hand${f}${i}`), b = at(`${S}Hand${f}${i + 1}`);
        const d = norm(sub(b, a)); const pad = 0.0008 * H;
        shell(`${S}Hand${f}${i}`, i === 1 && f === "Thumb" ? 0 : 0, add(a, mul(d, pad)), sub(b, mul(d, pad)), Y, [r * H * (1 - 0.06 * i), r * H * (1 - 0.06 * i)], [r * H * (0.94 - 0.06 * i), r * H * (0.94 - 0.06 * i)], "", 10, 3, 2);
      }
    }
    // Leg.
    shell(`${S}UpLeg`, 0, add(at(`${S}UpLeg`), [0, -0.01 * H, 0]), add(at(`${S}Leg`), [0, 0.022 * H, 0]), X, [0.05 * H * g, 0.052 * H * g], [0.034 * H * g, 0.036 * H * g]);
    shell(`${S}Leg`, 1, at(`${S}Leg`), add(at(`${S}Leg`), [0, 0.001 * H, 0]), X, [0.031 * H * g, 0.031 * H * g], [0.031 * H * g, 0.031 * H * g], "", 16, 6, 1);
    shell(`${S}Leg`, 0, add(at(`${S}Leg`), [0, -0.024 * H, 0]), add(at(`${S}Foot`), [0, 0.02 * H, 0]), X, [0.034 * H * g, 0.036 * H * g], [0.021 * H * g, 0.022 * H * g]);
    shell(`${S}Foot`, 1, at(`${S}Foot`), add(at(`${S}Foot`), [0, 0.001 * H, 0]), X, [0.02 * H * g, 0.02 * H * g], [0.02 * H * g, 0.02 * H * g], "", 12, 5, 1);
    shell(`${S}Foot`, 0, add(at(`${S}Foot`), [0, -0.022 * H, -0.02 * H]), add(at(`${S}ToeBase`), [0, 0.003 * H, -0.004 * H]), X, [0.022 * H, 0.016 * H], [0.029 * H, 0.012 * H]);
    shell(`${S}ToeBase`, 0, add(at(`${S}ToeBase`), [0, 0, 0.004 * H]), add(at(`${S}Toe_End`), [0, 0, -0.008 * H]), X, [0.027 * H, 0.0085 * H], [0.024 * H, 0.0075 * H]);
  }
  // ---- shape keys
  const nV = positions.length / 3;
  const jaw: number[] = new Array(nV * 3).fill(0), blinkL: number[] = new Array(nV * 3).fill(0), blinkR: number[] = new Array(nV * 3).fill(0);
  const hinge: Vec3 = [0, 0.918 * H, -0.01 * H]; const mouthY = 0.908 * H; const angle = (20 * Math.PI) / 180;
  for (let i = 0; i < nV; i++) {
    const q: Vec3 = [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!];
    if (tags[i] === "head") {
      const w = Math.min(1, Math.max(0, (mouthY - q[1]) / (0.012 * H))) * Math.min(1, Math.max(0, (q[2] - hinge[2]) / (0.03 * H)));
      if (w > 0) {
        const r = sub(q, hinge); const a = angle * w;
        const y = r[1] * Math.cos(a) - r[2] * Math.sin(a), z = r[1] * Math.sin(a) + r[2] * Math.cos(a);
        jaw[i * 3 + 1] = y - r[1]; jaw[i * 3 + 2] = z - r[2];
      }
    }
    for (const [S, out] of [["Left", blinkL], ["Right", blinkR]] as const) {
      if (tags[i] !== `eye${S}`) continue;
      const c = at(`${S}Eye`); // squash the eye shut to a thin line, a little below its middle
      out[i * 3 + 1] = (c[1] - 0.002 * H + (q[1] - c[1]) * 0.08) - q[1];
    }
  }
  const round = (a: number[]) => a.map((v) => Math.round(v * 1e6) / 1e6);
  const indices: number[] = []; const groups: MannequinData["groups"] = [];
  for (const m of [0, 1, 2] as const) { groups.push({ start: indices.length, count: tris[m].length, material: m }); for (const k of tris[m]) indices.push(k); }
  return {
    params, bones, positions: round(positions), indices, skinIndex, skinWeight, groups,
    morphs: [{ name: "jawOpen", deltas: round(jaw) }, { name: "eyeBlinkLeft", deltas: round(blinkL) }, { name: "eyeBlinkRight", deltas: round(blinkR) }],
  };
}
