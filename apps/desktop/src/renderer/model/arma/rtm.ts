/**
 * Arma 3 animation files (RTM, "RTM_0101" layout), written straight from a saved move.
 *
 * What an RTM holds, per frame and per bone: the bone's transform in model space from the
 * skeleton's rest pose to this frame's pose (rest → posed, so a frame at rest is identity), in
 * Arma's axes: left-handed, Y up, X to the character's right, Z forward, metres. Rows are the
 * images of the X, Y and Z axes, then the translation (Direct3D row-vector layout), 12 floats.
 *
 * Layout (little-endian): "RTM_0101", motion vector (3 floats), frame count and bone count
 * (uint32 each), bone names (32 bytes each, zero padded), then per frame: phase 0..1 (float) and
 * per bone its 32-byte name and 12 floats.
 *
 * The move has to be on a character built on Arma's man skeleton (the Arma 3 Samples character
 * example), so the bones have Arma's names and joint positions. Copy captured motion onto that
 * character first, then save it as a move.
 */
import type { Quat, RigBone, SourceFrame, Vec3 } from "@apex/contract";
import { mapRig, quatConj, quatMul, quatNormalize, rotateVec } from "@apex/contract";
import { armaBoneName } from "./skeleton";

export interface Pose { q: Quat; p: Vec3 }
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec3): Vec3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];

/** Model-space pose of every bone (parents first), from rest positions and the frame's rotations. */
export function worldPoses(bones: readonly RigBone[], frame?: SourceFrame, hips?: string): Map<string, Pose> {
  const out = new Map<string, Pose>();
  for (const b of bones) {
    const lq = quatNormalize(frame?.rot[b.name] ?? b.rot ?? [0, 0, 0, 1]);
    const lp = (b.name === hips && frame?.hips) ? frame.hips : (b.pos ?? [0, 0, 0]);
    const par = b.parent ? out.get(b.parent) : undefined;
    out.set(b.name, par ? { q: quatNormalize(quatMul(par.q, lq)), p: add(par.p, rotateVec(par.q, lp)) } : { q: lq, p: lp });
  }
  return out;
}

/** Rest → posed, in model space. */
export function deltaPose(rest: Pose, posed: Pose): Pose {
  const q = quatNormalize(quatMul(posed.q, quatConj(rest.q)));
  return { q, p: sub(posed.p, rotateVec(q, rest.p)) };
}

export interface ArmaAxes {
  /** Model-space directions of Arma's X (character's right), Y (up) and Z (forward). */
  right: Vec3; up: Vec3; forward: Vec3;
  /** Model units → metres. */
  metres: number;
  warnings: string[];
}

/** Works out which way the character stands and its units from its rest pose. */
export function armaAxes(bones: readonly RigBone[], metresOverride?: number): ArmaAxes | { error: string } {
  const rest = worldPoses(bones);
  const at = (arma: string) => { const b = bones.find((x) => armaBoneName(x.name) === arma); return b ? rest.get(b.name)?.p : undefined; };
  const pelvis = at("Pelvis"), head = at("head"), la = at("LeftArm"), ra = at("RightArm"), lf = at("LeftFoot"), rf = at("RightFoot"), lt = at("LeftToeBase");
  if (!pelvis || !head || !la || !ra || !lf || !rf) return { error: "This character isn't on Arma's man skeleton (it needs Pelvis, head, LeftArm, RightArm, LeftFoot and RightFoot). Use the Arma 3 Samples character example and copy the motion onto it first." };
  const warnings: string[] = [];
  const feet = scale(add(lf, rf), 0.5);
  const up = norm(sub(head, feet));
  let right = sub(ra, la); right = norm(sub(right, scale(up, dot(right, up))));
  const forward = norm(cross(up, right));
  if (lt && dot(sub(lt, lf), forward) < 0) warnings.push("The toes point backwards relative to the arms; check the character's left and right bone names.");
  const height = dot(sub(head, feet), up);
  let metres = metresOverride ?? 1;
  if (!metresOverride) {
    if (height > 100 && height < 300) metres = 0.01;
    else if (height > 1000 && height < 3000) metres = 0.001;
    else if (!(height > 1 && height < 3)) { metres = 1.6 / height; warnings.push(`Couldn't tell the character's units (feet to head is ${height.toFixed(2)}); scaled it to 1.6 m.`); }
  }
  return { right, up, forward, metres, warnings };
}

/** A model-space delta pose as Arma's 12 floats (rows: X image, Y image, Z image, translation). */
export function armaMatrix(d: Pose, ax: ArmaAxes): number[] {
  const toArma = (v: Vec3): Vec3 => [dot(v, ax.right), dot(v, ax.up), dot(v, ax.forward)];
  // Arma basis vectors expressed in model space, rotated, then expressed in Arma space again.
  const basis = [ax.right, ax.up, ax.forward] as const;
  const rows = basis.map((b) => toArma(rotateVec(d.q, b)));
  const t = scale(toArma(d.p), ax.metres);
  return [...rows[0]!, ...rows[1]!, ...rows[2]!, ...t];
}

export interface RtmOptions {
  /** Gestures and moves that stay on the spot: motion vector 0. Default true. False: the motion vector is the pelvis's travel over the move (the animation itself always stays on the spot, as Arma expects). */
  inPlace?: boolean;
  /** Model units → metres; worked out from the height when left out. */
  metres?: number;
  /** Keep every Nth frame (1 = all). The first and last frames are always kept. */
  step?: number;
}
export interface RtmResult { data: Uint8Array; bones: string[]; frames: number; seconds: number; motion: Vec3; warnings: string[] }

/** Writes a move as an RTM. Returns an error when the move isn't on Arma's skeleton. */
export function moveToRtm(move: { bones: RigBone[]; frames: SourceFrame[]; fps: number; overrides?: Record<string, string> }, opts: RtmOptions = {}): RtmResult | { error: string } {
  if (move.frames.length < 1) return { error: "The move has no frames." };
  const ax = armaAxes(move.bones, opts.metres);
  if ("error" in ax) return ax;
  const warnings = [...ax.warnings];
  const used = move.bones.map((b) => ({ rig: b.name, arma: armaBoneName(b.name) })).filter((x): x is { rig: string; arma: string } => !!x.arma);
  const seen = new Set<string>();
  const bones = used.filter((x) => (seen.has(x.arma) ? false : (seen.add(x.arma), true)));
  if (bones.length < 20) warnings.push(`Only ${bones.length} of the character's bones are Arma bones; the animation will move only those.`);
  const hips = mapRig(move.bones, move.overrides as never).roles.hips;
  const step = Math.max(1, Math.round(opts.step ?? 1));
  const idx: number[] = [];
  for (let i = 0; i < move.frames.length; i += step) idx.push(i);
  if (idx[idx.length - 1] !== move.frames.length - 1) idx.push(move.frames.length - 1);
  if (idx.length === 1) idx.push(0); // a pose: two identical frames, like the game's own static poses

  const rest = worldPoses(move.bones);
  const pelvisRig = bones.find((b) => b.arma === "Pelvis")?.rig;
  const frames = idx.map((i) => worldPoses(move.bones, move.frames[i], hips));
  let motion: Vec3 = [0, 0, 0];
  if (opts.inPlace === false && pelvisRig) {
    const a = frames[0]!.get(pelvisRig)!.p, b = frames[frames.length - 1]!.get(pelvisRig)!.p;
    const d = sub(b, a);
    motion = scale([dot(d, ax.right), 0, dot(d, ax.forward)], ax.metres);
  }

  const n = frames.length, nb = bones.length;
  const buf = new ArrayBuffer(8 + 12 + 8 + 32 * nb + n * (4 + nb * (32 + 48)));
  const dv = new DataView(buf), u8 = new Uint8Array(buf);
  let o = 0;
  const ascii = (s: string, len: number) => { for (let k = 0; k < len; k++) u8[o + k] = k < s.length ? s.charCodeAt(k) & 0x7f : 0; o += len; };
  const f32 = (x: number) => { dv.setFloat32(o, x, true); o += 4; };
  ascii("RTM_0101", 8);
  // Motion vector: the file stores it X, Z, Y.
  f32(motion[0]); f32(motion[2]); f32(motion[1]);
  dv.setUint32(o, n, true); o += 4; dv.setUint32(o, nb, true); o += 4;
  for (const b of bones) ascii(b.arma, 32);
  frames.forEach((fr, k) => {
    f32(n > 1 ? k / (n - 1) : 0);
    for (const b of bones) {
      ascii(b.arma, 32);
      const d = deltaPose(rest.get(b.rig)!, fr.get(b.rig)!);
      // The pelvis keeps its height and sway but not its travel across the ground: Arma moves the
      // unit itself (by the motion vector, for moves that travel).
      if (pelvisRig) {
        const drift = sub(fr.get(pelvisRig)!.p, rest.get(pelvisRig)!.p);
        const flat = sub(drift, scale(ax.up, dot(drift, ax.up)));
        d.p = sub(d.p, flat);
      }
      for (const x of armaMatrix(d, ax)) f32(x);
    }
  });
  const seconds = (move.frames.length - 1) / (move.fps || 30);
  return { data: u8, bones: bones.map((b) => b.arma), frames: n, seconds, motion, warnings };
}

/** Reads an RTM_0101 file back (for checks): bone names and each frame's phase and 12 floats per bone. */
export function readRtm(data: Uint8Array): { motion: Vec3; bones: string[]; frames: { phase: number; m: Record<string, number[]> }[] } {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let o = 0;
  const str = (len: number) => { let s = ""; for (let k = 0; k < len; k++) { const c = data[o + k]!; if (!c) break; s += String.fromCharCode(c); } o += len; return s; };
  const f32 = () => { const v = dv.getFloat32(o, true); o += 4; return v; };
  if (str(8) !== "RTM_0101") throw new Error("Not an RTM_0101 file");
  const x = f32(), z = f32(), y = f32();
  const n = dv.getUint32(o, true), nb = dv.getUint32(o + 4, true); o += 8;
  const bones = Array.from({ length: nb }, () => str(32));
  const frames = Array.from({ length: n }, () => {
    const phase = f32(); const m: Record<string, number[]> = {};
    for (let b = 0; b < nb; b++) { const name = str(32); m[name] = Array.from({ length: 12 }, f32); }
    return { phase, m };
  });
  return { motion: [x, y, z], bones, frames };
}
