/**
 * My moves: motion the user saved from a character (a copied clip, motion capture, hand-keyed
 * poses) that can be put on any character later, from the playhead, faster or slower, bigger or
 * smaller, repeated, or in place. A move keeps the frames on its own skeleton, so the retarget
 * solver fits it to whichever body it goes on.
 */
import type { Quat, RigBone, SourceFrame, Vec3 } from "@apex/contract";
import { mapRig, quatConj, quatMul, quatNormalize, quatSlerp, rotateVec } from "@apex/contract";
import type { MotionFrames, RoleMap } from "./copy-motion";

export interface SavedMove {
  version: 1;
  id: string;
  name: string;
  /** ISO date. */
  created: string;
  /** What it was saved from (character and clip), for the list. */
  from?: string;
  fps: number;
  /** The skeleton the frames are on (rest = bind pose) and its pairing. */
  bones: RigBone[];
  overrides?: RoleMap;
  frames: SourceFrame[];
}

/** One line of the library index (the frames live in the move's own file). */
export interface MoveEntry { id: string; name: string; seconds: number; created: string; from?: string }

export const MOVES_DIR = "My moves";
export const MOVES_INDEX = "moves.json";
export const moveFile = (id: string) => `${id}.json`;

export const moveSeconds = (m: Pick<SavedMove, "fps" | "frames">) => Math.max(0, (m.frames.length - 1) / (m.fps || 30));
export const entryOf = (m: SavedMove): MoveEntry => ({ id: m.id, name: m.name, seconds: Math.round(moveSeconds(m) * 100) / 100, created: m.created, ...(m.from ? { from: m.from } : {}) });

const r5 = (x: number) => Math.round(x * 1e6) / 1e6;

/** A move from frames, rounded so the file stays small. */
export function makeMove(id: string, name: string, src: { bones: readonly RigBone[]; overrides?: RoleMap; frames: readonly SourceFrame[]; fps: number }, from?: string, created = new Date().toISOString()): SavedMove {
  const used = new Set<string>();
  for (const f of src.frames) for (const k of Object.keys(f.rot)) used.add(k);
  const frames = src.frames.map((f) => {
    const rot: Record<string, Quat> = {};
    for (const [k, q] of Object.entries(f.rot)) rot[k] = q.map(r5) as Quat;
    return { rot, ...(f.hips ? { hips: f.hips.map(r5) as Vec3 } : {}) };
  });
  return { version: 1, id, name: name.trim() || "Move", created, ...(from ? { from } : {}), fps: src.fps, bones: src.bones.map((b) => ({ ...b })), ...(src.overrides && Object.keys(src.overrides).length ? { overrides: src.overrides } : {}), frames };
}

/** Reads a move file; null when it isn't one. */
export function parseMove(text: string): SavedMove | null {
  try {
    const m = JSON.parse(text) as SavedMove;
    if (m?.version !== 1 || !m.id || !Array.isArray(m.frames) || !Array.isArray(m.bones) || !(m.fps > 0)) return null;
    return m;
  } catch { return null; }
}

export function parseIndex(text: string | null): MoveEntry[] {
  if (!text) return [];
  try {
    const a = JSON.parse(text) as MoveEntry[];
    return Array.isArray(a) ? a.filter((e) => e && typeof e.id === "string" && typeof e.name === "string") : [];
  } catch { return []; }
}

export function searchMoves(list: readonly MoveEntry[], q: string): MoveEntry[] {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter((e) => words.every((w) => e.name.toLowerCase().includes(w) || (e.from ?? "").toLowerCase().includes(w)));
}

export interface MoveOptions {
  /** Playback speed (2 = twice as fast). */
  speed: number;
  /** Size of the movement: below 1 smaller (subtler), above 1 bigger (exaggerated). */
  size: number;
  /** Times to play it, one after another. */
  repeat: number;
}

/** Average rotation of a bone over the frames. */
function meanRot(qs: readonly Quat[]): Quat {
  const ref = qs[0]!; const s: Quat = [0, 0, 0, 0];
  for (const q of qs) { const k = q[0] * ref[0] + q[1] * ref[1] + q[2] * ref[2] + q[3] * ref[3] < 0 ? -1 : 1; for (let i = 0; i < 4; i++) s[i]! += q[i]! * k; }
  return quatNormalize(s);
}

/** The skeleton's up direction in the hips' parent space (hips toward head at rest). */
function upInHipsParent(bones: readonly RigBone[], overrides?: RoleMap): Vec3 | null {
  const map = mapRig(bones, overrides);
  const hips = map.roles.hips, head = map.roles.head;
  if (!hips || !head) return null;
  const by = new Map(bones.map((b) => [b.name, b] as const));
  // Walk from the head up to the hips, composing rest transforms (in the hips' parent space).
  let p: Vec3 = [0, 0, 0]; let name: string | undefined = head;
  const chain: RigBone[] = [];
  while (name && name !== hips) { const b = by.get(name); if (!b) return null; chain.push(b); name = b.parent; }
  const h = by.get(hips); if (!name || !h) return null;
  chain.push(h);
  for (const b of chain) p = [...addV(rotateVec(b.rot ?? [0, 0, 0, 1], p), b.pos ?? [0, 0, 0])] as Vec3;
  const hp = h.pos ?? [0, 0, 0];
  const d: Vec3 = [p[0] - hp[0], p[1] - hp[1], p[2] - hp[2]]; const l = Math.hypot(...d);
  return l > 1e-9 ? [d[0] / l, d[1] / l, d[2] / l] : null;
}
const addV = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const dotV = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The part of rotation `q` about axis `u` (unit). */
function twist(q: Quat, u: Vec3): Quat {
  const d = q[0] * u[0] + q[1] * u[1] + q[2] * u[2];
  const t: Quat = [u[0] * d, u[1] * d, u[2] * d, q[3]];
  const l = Math.hypot(...t); return l > 1e-9 ? [t[0] / l, t[1] / l, t[2] / l, t[3] / l] : [0, 0, 0, 1];
}

/**
 * The move's frames ready for the solver, with speed, size and repeats applied. Size scales each
 * bone's movement around its average pose (and the hips' up-and-down), so the posture stays and
 * only the motion grows or shrinks; repeats carry on from where the last one ended (a walk keeps
 * walking, a turn keeps turning).
 */
export function moveFrames(m: SavedMove, o: MoveOptions): MotionFrames {
  const speed = Math.max(0.05, o.speed || 1);
  const size = Math.max(0, o.size ?? 1);
  const map = mapRig(m.bones, m.overrides);
  const hips = map.roles.hips;
  // Rounding in the file leaves rotations a hair off unit length; the solver expects unit quaternions.
  let frames = m.frames.map((f) => ({ rot: Object.fromEntries(Object.entries(f.rot).map(([k, q]) => [k, quatNormalize(q)])) as Record<string, Quat>, ...(f.hips ? { hips: [...f.hips] as Vec3 } : {}) }));
  const up = upInHipsParent(m.bones, m.overrides);
  if (Math.abs(size - 1) > 1e-6 && frames.length > 1) {
    const names = new Set<string>(); for (const f of frames) for (const k of Object.keys(f.rot)) names.add(k);
    for (const nm of names) {
      const qs = frames.map((f) => f.rot[nm]).filter((q): q is Quat => !!q);
      if (qs.length !== frames.length) continue;
      const mean = meanRot(qs);
      frames.forEach((f, i) => { f.rot[nm] = quatNormalize(quatSlerp(mean, qs[i]!, size)); });
    }
    if (up && frames.every((f) => f.hips)) {
      const h = frames.map((f) => dotV(f.hips!, up)); const mh = h.reduce((a, b) => a + b, 0) / h.length;
      frames.forEach((f, i) => { const dh = (h[i]! - mh) * (size - 1); f.hips = addV(f.hips!, [up[0] * dh, up[1] * dh, up[2] * dh]); });
    }
  }
  const n = Math.max(1, Math.round(o.repeat || 1));
  if (n > 1 && frames.length > 1 && hips) {
    const first = frames[0]!, last = frames[frames.length - 1]!;
    // Turn and travel from the first frame to the last, about and across the up axis.
    const q0 = first.rot[hips], q1 = last.rot[hips];
    const R = up && q0 && q1 ? twist(quatMul(q1, quatConj(q0)), up) : ([0, 0, 0, 1] as Quat);
    const p0 = first.hips, p1 = last.hips;
    const D: Vec3 = p0 && p1 ? (() => { const d: Vec3 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]]; if (!up) return d; const k = dotV(d, up); return [d[0] - up[0] * k, d[1] - up[1] * k, d[2] - up[2] * k]; })() : [0, 0, 0];
    const out: typeof frames = [...frames];
    let Rk: Quat = [0, 0, 0, 1]; let Tk: Vec3 = [0, 0, 0];
    // A move that doesn't end the way it began eases out of where the last pass ended over the
    // first part of the next, so the repeat doesn't jump.
    const ease = Math.min(Math.floor((frames.length - 1) / 2), Math.max(1, Math.round(m.fps * 0.4)));
    const placed = (f: (typeof frames)[number]) => {
      const rot = { ...f.rot };
      if (q0 && f.rot[hips]) rot[hips] = quatNormalize(quatMul(Rk, f.rot[hips]!));
      const hp = f.hips && p0 ? addV(addV(rotateVec(Rk, [f.hips[0] - p0[0], f.hips[1] - p0[1], f.hips[2] - p0[2]]), p0), Tk) : f.hips;
      return { rot, ...(hp ? { hips: hp } : {}) };
    };
    for (let k = 1; k < n; k++) {
      Tk = addV(Tk, rotateVec(Rk, D)); Rk = quatNormalize(quatMul(Rk, R));
      const end = out[out.length - 1]!, begin = placed(frames[0]!);
      const dRot: Record<string, Quat> = {};
      for (const [b, q] of Object.entries(begin.rot)) { const e = end.rot[b]; if (e) dRot[b] = quatNormalize(quatMul(e, quatConj(q))); }
      const dHips: Vec3 | null = end.hips && begin.hips ? [end.hips[0] - begin.hips[0], end.hips[1] - begin.hips[1], end.hips[2] - begin.hips[2]] : null;
      // The last frame of one pass is the first of the next.
      for (let i = 1; i < frames.length; i++) {
        const f = placed(frames[i]!);
        if (i < ease) {
          const x = i / ease; const w = 1 - x * x * (3 - 2 * x);
          for (const [b, d] of Object.entries(dRot)) { const q = f.rot[b]; if (q) f.rot[b] = quatNormalize(quatMul(quatSlerp([0, 0, 0, 1], d, w), q)); }
          if (dHips && f.hips) f.hips = addV(f.hips, [dHips[0] * w, dHips[1] * w, dHips[2] * w]);
        }
        out.push(f);
      }
    }
    frames = out;
  }
  return { name: m.name, bones: m.bones, ...(m.overrides ? { overrides: m.overrides } : {}), frames, fps: m.fps * speed };
}
