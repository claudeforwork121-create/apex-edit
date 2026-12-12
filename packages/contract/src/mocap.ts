/**
 * Motion capture from video (stage 1: body). A tracker (MediaPipe's pose landmarker, inside the
 * engine) finds 33 body points per frame; this file turns them into motion on the built-in
 * mannequin, which the stage 0 retarget then copies onto any character.
 *
 * Steps (all pure math, shared by the editor, the engine and the proof run):
 * 1. Follow one person through the clip (`followPerson`).
 * 2. Clean: points the tracker can't see are marked; gaps up to 0.3 s are filled from the frames
 *    around them; a One Euro filter, run forward and backward so it adds no lag, smooths jitter.
 * 3. Place the body: the hip-centred 3D points are fitted to where the tracker saw them in the
 *    picture, which gives the person's path through the room (root motion). The floor comes from
 *    where the feet stand, so a tilted camera still gives a level floor.
 * 4. Pose the mannequin: hips and chest from the hip and shoulder lines, limbs from where each
 *    segment points (the bend of the elbow or knee, the thumb side of the hand and the toes set the
 *    twist), head from the ears, eyes and nose.
 * 5. Feet: a foot is planted when it is low and nearly still for 3+ frames (sensitivity is a
 *    setting); planted feet are pinned with leg IK and the hips settle so legs never stretch. This,
 *    joint limits and In place reuse the stage 0 retarget (`retargetClip`) onto the mannequin.
 *
 * Coordinates: tracker points are in camera space (x right, y down, z away from the camera,
 * metres). The mannequin is Y up, facing +Z (toward the camera when you face it).
 */
import type { Vec3 } from "./project";
import { quatConj, quatFromAxisAngle, quatFromBasis, quatMul, quatNormalize, rotateVec, type Quat } from "./assembly";
import { buildMannequin } from "./mannequin";
import { liftWithModel, type DepthModel } from "./mocap-depth";
import { quatSlerp, retargetClip, type RetargetClip, type RigBone, type SourceFrame } from "./retarget";

// ---------------------------------------------------------------- landmarks
/** The pose landmarker's 33 points, in its order. */
export const POSE_LANDMARKS = [
  "nose", "leftEyeInner", "leftEye", "leftEyeOuter", "rightEyeInner", "rightEye", "rightEyeOuter", "leftEar", "rightEar", "mouthLeft", "mouthRight",
  "leftShoulder", "rightShoulder", "leftElbow", "rightElbow", "leftWrist", "rightWrist", "leftPinky", "rightPinky", "leftIndex", "rightIndex", "leftThumb", "rightThumb",
  "leftHip", "rightHip", "leftKnee", "rightKnee", "leftAnkle", "rightAnkle", "leftHeel", "rightHeel", "leftFootIndex", "rightFootIndex",
] as const;
export type PoseLandmarkName = (typeof POSE_LANDMARKS)[number];
const LM = Object.fromEntries(POSE_LANDMARKS.map((n, i) => [n, i])) as Record<PoseLandmarkName, number>;
export const POSE_LANDMARK_INDEX: Readonly<Record<PoseLandmarkName, number>> = LM;
/** Lines between points, for drawing the tracked skeleton over the video. */
export const POSE_CONNECTIONS: readonly [number, number][] = [
  [11, 12], [11, 23], [12, 24], [23, 24], [11, 13], [13, 15], [12, 14], [14, 16], [15, 17], [15, 19], [17, 19], [15, 21], [16, 18], [16, 20], [18, 20], [16, 22],
  [23, 25], [25, 27], [27, 29], [29, 31], [27, 31], [24, 26], [26, 28], [28, 30], [30, 32], [28, 32], [0, 2], [0, 5], [2, 7], [5, 8], [9, 10],
];

/** One person in one frame, as the tracker reports them. */
export interface PoseLandmarks {
  /** 33 × [x, y, z]: metres, centred between the hips, camera axes (x right, y down, z away). */
  world: number[];
  /** 33 × [x, y, z]: x and y as fractions of the picture's width and height; z is relative depth. */
  image: number[];
  /** 33 values 0..1: how sure the tracker is that each point is visible. */
  vis: number[];
}
export interface PoseTrackFrame {
  /** Seconds since the track's first frame. */
  t: number;
  /** Everyone found in this frame (empty when no one was). */
  poses: PoseLandmarks[];
}
/** What tracking one clip produced, cached so changing a setting never tracks again. */
export interface PoseTrack {
  version: 1;
  /** Frames per second of `frames` (the clip's own rate). */
  fps: number;
  /** Size of the picture the tracker saw (the downscaled copy) and of the original. */
  width: number; height: number;
  sourceWidth?: number; sourceHeight?: number;
  /** Source seconds of frame 0. */
  start: number;
  /** "heavy" (most accurate) or "full" (faster). */
  model: "heavy" | "full";
  frames: PoseTrackFrame[];
  /** Measured speed of tracking (decode + track) in frames per second, and where it ran. */
  speed?: { fps: number; device: string; decodeMs?: number; trackMs?: number };
}

// ---------------------------------------------------------------- small vector helpers
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const norm = (a: Vec3): Vec3 => { const l = len(a); return l > 1e-12 ? mul(a, 1 / l) : [0, 0, 0]; };
const lerp3 = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const perp = (v: Vec3, axis: Vec3): Vec3 => sub(v, mul(axis, dot(v, axis)));
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const smooth01 = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const ID: Quat = [0, 0, 0, 1];
const DEG = 180 / Math.PI;
const angleDeg = (a: Vec3, b: Vec3) => Math.acos(clamp(dot(norm(a), norm(b)), -1, 1)) * DEG;

// ---------------------------------------------------------------- following one person
function poseBox(p: PoseLandmarks): { cx: number; cy: number; size: number } {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 11; i < 33; i++) { if (p.vis[i]! < 0.3) continue; const x = p.image[i * 3]!, y = p.image[i * 3 + 1]!; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (!(x1 > x0)) { x0 = x1 = p.image[23 * 3]!; y0 = y1 = p.image[23 * 3 + 1]!; }
  return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, size: Math.max(x1 - x0, y1 - y0, 0.01) };
}

/** Which person (index into `frames[f].poses`) a click at picture position (x, y) on frame `f` picks, or -1. */
export function personAt(track: PoseTrack, f: number, x: number, y: number): number {
  const poses = track.frames[f]?.poses ?? [];
  let best = -1, bd = Infinity;
  poses.forEach((p, i) => { const b = poseBox(p); const d = Math.hypot((b.cx - x) / b.size, (b.cy - y) / b.size); if (d < bd) { bd = d; best = i; } });
  return bd < 1.2 ? best : -1;
}

/**
 * The one person to capture in every frame (null where they weren't found). Starts from `pick`
 * (a frame and person index, e.g. from a click) or the biggest person in the first frame anyone
 * is in, then keeps to whoever is nearest where they were, in both directions through the clip.
 */
export function followPerson(track: PoseTrack, pick?: { frame: number; index: number }): (PoseLandmarks | null)[] {
  const n = track.frames.length; const out: (PoseLandmarks | null)[] = new Array(n).fill(null);
  let f0 = pick && track.frames[pick.frame]?.poses[pick.index] ? pick.frame : track.frames.findIndex((f) => f.poses.length > 0);
  if (f0 < 0) return out;
  const first = pick && f0 === pick.frame ? track.frames[f0]!.poses[pick.index]! : track.frames[f0]!.poses.reduce((a, b) => (poseBox(b).size > poseBox(a).size ? b : a));
  out[f0] = first;
  for (const dir of [1, -1]) {
    let last = poseBox(first); let lostFor = 0;
    for (let f = f0 + dir; f >= 0 && f < n; f += dir) {
      const poses = track.frames[f]!.poses;
      let best: PoseLandmarks | null = null, bd = Infinity;
      for (const p of poses) { const b = poseBox(p); const d = Math.hypot(b.cx - last.cx, b.cy - last.cy) / last.size + Math.abs(Math.log(b.size / last.size)); if (d < bd) { bd = d; best = p; } }
      // Someone far from where our person was is someone else (allow more room the longer they're gone).
      if (best && bd < 0.6 + 0.1 * lostFor) { out[f] = best; last = poseBox(best); lostFor = 0; } else lostFor++;
    }
  }
  return out;
}

// ---------------------------------------------------------------- left/right mix-ups
const SWAP_GROUPS: readonly (readonly [number, number])[][] = [
  [[25, 26], [27, 28], [29, 30], [31, 32]], // legs
  [[13, 14], [15, 16], [17, 18], [19, 20], [21, 22]], // arms
];
/**
 * The tracker sometimes labels the left leg (or arm) as the right for a few frames, mostly when
 * filmed side-on and the limbs cross. Real limbs move smoothly, so for each group the labelling
 * (as given, or swapped) that keeps every point closest to where its own motion was heading wins,
 * over the whole clip at once (a shortest path through the frames). Returns new poses.
 */
export function fixSwaps(people: readonly (PoseLandmarks | null)[]): (PoseLandmarks | null)[] {
  const out = people.map((p) => (p ? { world: [...p.world], image: [...p.image], vis: [...p.vis] } : null));
  const n = out.length;
  for (const grp of SWAP_GROUPS) {
    // Picture positions of the group's points, each frame, both labellings (person-size units).
    const pos = (t: number, s: 0 | 1): number[] => {
      const p = out[t]!; const b = poseBox(p); const v: number[] = [];
      for (const [l, r] of grp) { const a = s ? r : l, c = s ? l : r; v.push(p.image[a * 3]! / b.size, p.image[a * 3 + 1]! / b.size, p.image[c * 3]! / b.size, p.image[c * 3 + 1]! / b.size); }
      return v;
    };
    // Run separately over each stretch where the person was found.
    let t0 = 0;
    while (t0 < n) {
      if (!out[t0]) { t0++; continue; }
      let t1 = t0; while (t1 + 1 < n && out[t1 + 1]) t1++;
      const len = t1 - t0 + 1;
      if (len >= 3) {
        const P = Array.from({ length: len }, (_v, k) => [pos(t0 + k, 0), pos(t0 + k, 1)] as const);
        const dist = (a: readonly number[], b: readonly number[]) => { let d = 0; for (let i = 0; i < a.length; i += 2) d += Math.hypot(a[i]! - b[i]!, a[i + 1]! - b[i + 1]!); return d; };
        // State: labelling at (k−1, k). Cost: distance from the constant-speed guess, plus a small
        // price for disagreeing with the tracker, so an even call keeps its labels.
        const KEEP = 0.02;
        let cost = new Map<number, number>(); const back: Map<number, number>[] = [];
        for (const a of [0, 1] as const) for (const b of [0, 1] as const) cost.set(a * 2 + b, dist(P[1]![b], P[0]![a]) + KEEP * (a + b));
        for (let k = 2; k < len; k++) {
          const next = new Map<number, number>(); const bk = new Map<number, number>();
          for (const b of [0, 1] as const) for (const c of [0, 1] as const) {
            let best = Infinity, arg = 0;
            for (const a of [0, 1] as const) {
              const prev = cost.get(a * 2 + b)!; const pred = P[k - 1]![b].map((v, i) => 2 * v - P[k - 2]![a][i]!);
              const cst = prev + dist(P[k]![c], pred) + KEEP * c;
              if (cst < best) { best = cst; arg = a; }
            }
            next.set(b * 2 + c, best); bk.set(b * 2 + c, arg);
          }
          cost = next; back.push(bk);
        }
        let state = [...cost.entries()].sort((x, y) => x[1] - y[1])[0]![0];
        const labels = new Array<number>(len); labels[len - 1] = state & 1; labels[len - 2] = state >> 1;
        for (let k = len - 1; k >= 2; k--) { const a = back[k - 2]!.get(state)!; labels[k - 2] = a; state = a * 2 + (state >> 1); }
        labels.forEach((sw, k) => {
          if (!sw) return; const p = out[t0 + k]!;
          for (const [l, r] of grp) { for (const arr of [p.world, p.image]) for (let c = 0; c < 3; c++) { const x = arr[l * 3 + c]!; arr[l * 3 + c] = arr[r * 3 + c]!; arr[r * 3 + c] = x; } const v = p.vis[l]!; p.vis[l] = p.vis[r]!; p.vis[r] = v; }
        });
      }
      t0 = t1 + 1;
    }
  }
  return out;
}

// ---------------------------------------------------------------- filtering
/**
 * One Euro filter (Casiez et al. 2012): smooth when still, responsive when moving. `minCutoff` (Hz)
 * sets how smooth a still point is, `beta` how fast the cutoff opens up with speed.
 */
export function oneEuro(values: readonly number[], fps: number, minCutoff: number, beta: number, dCutoff = 1): number[] {
  const out: number[] = new Array(values.length); const te = 1 / fps;
  const alpha = (c: number) => { const r = 2 * Math.PI * c * te; return r / (r + 1); };
  let x = values[0] ?? 0, dx = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (i === 0) { out[0] = x = v; continue; }
    const d = (v - x) / te; dx = dx + alpha(dCutoff) * (d - dx);
    const c = minCutoff + beta * Math.abs(dx);
    x = x + alpha(c) * (v - x); out[i] = x;
  }
  return out;
}
/** One Euro run forward and backward and averaged: the backward pass looks ahead, so the result has no lag. */
export function oneEuroZeroLag(values: readonly number[], fps: number, minCutoff: number, beta: number): number[] {
  const f = oneEuro(values, fps, minCutoff, beta);
  const b = oneEuro([...values].reverse(), fps, minCutoff, beta).reverse();
  return f.map((v, i) => (v + b[i]!) / 2);
}
/** Smoothing setting (0 snappy … 1 smooth) → One Euro parameters. */
export function smoothingParams(s: number): { minCutoff: number; beta: number } {
  const k = clamp(s, 0, 1);
  return { minCutoff: 6 * Math.pow(0.4 / 6, k), beta: 1.2 * Math.pow(0.08 / 1.2, k) };
}

/**
 * Fill gaps in a per-frame series where `ok[i]` is false: gaps no longer than `maxGap` frames are
 * filled by straight lines between the frames around them; longer gaps (and the clip's ends) hold
 * the nearest good value. Returns the filled series (the input is not changed).
 */
export function fillGaps(values: readonly number[], ok: readonly boolean[], maxGap: number): number[] {
  const n = values.length; const out = [...values];
  const good = ok.map((o, i) => o && Number.isFinite(values[i]!));
  if (!good.some(Boolean)) return out;
  let i = 0;
  while (i < n) {
    if (good[i]) { i++; continue; }
    let j = i; while (j < n && !good[j]) j++;
    const a = i - 1, b = j; // good neighbours (may be out of range)
    for (let k = i; k < j; k++) {
      if (a >= 0 && b < n && j - i <= maxGap) out[k] = values[a]! + ((values[b]! - values[a]!) * (k - a)) / (b - a);
      else out[k] = a >= 0 && (b >= n || k - a <= b - k) ? out[a]! : values[b]!;
    }
    i = j;
  }
  return out;
}

// ---------------------------------------------------------------- the mannequin's joints
/** Rest pose of the mannequin used for capture (1.8 m, average build): its bones and joint positions. */
export interface MocapRig { bones: RigBone[]; P: Map<string, Vec3>; legLength: number; height: number }
export function mocapRig(height = 1.8): MocapRig {
  const m = buildMannequin({ height });
  const P = new Map<string, Vec3>();
  for (const b of m.bones) { const p = b.parent ? P.get(b.parent)! : ([0, 0, 0] as Vec3); P.set(b.name, add(p, b.pos ?? [0, 0, 0])); }
  const leg = len(sub(P.get("LeftLeg")!, P.get("LeftUpLeg")!)) + len(sub(P.get("LeftFoot")!, P.get("LeftLeg")!));
  return { bones: m.bones, P, legLength: leg, height };
}

/** Where the head's tracked points sit on a neutral head, as fractions of standing height from the Head joint (left +X, up +Y, forward +Z). */
const HEAD_POINTS = {
  ear: [0.042, 0.058, -0.005] as Vec3, eye: [0.018, 0.064, 0.06] as Vec3, nose: [0, 0.04, 0.068] as Vec3,
  mouth: [0.014, 0.022, 0.058] as Vec3,
};

// ---------------------------------------------------------------- options and result
export interface MocapOptions {
  /** Apex Edit's depth model (parseDepthModel of resources/mocap/depth.bin): replaces the tracker's 3D guess. */
  depthModel?: DepthModel | DepthModel[];
  /** 0 snappy … 1 smooth (default 0.5). */
  smoothing?: number;
  /** Pin planted feet (default true). */
  lockFeet?: boolean;
  /** 0 … 1: how readily a foot counts as planted (default 0.5). */
  footSensitivity?: number;
  /** Keep the character on the spot (turns and sway stay). Default false (Moving). */
  inPlace?: boolean;
  /** Degrees turned about the vertical: fixes takes shot at an angle (default 0). */
  facing?: number;
  /** Scale your stride to the mannequin's legs (default true). Off keeps real-world metres. */
  heightMatch?: boolean;
  /** Frames of the track to use, inclusive (default all). */
  range?: [number, number];
  /** Which person (see `followPerson`). */
  person?: { frame: number; index: number };
  /** Camera's horizontal field of view in degrees (default 70, an iPhone's main camera in video). */
  fov?: number;
  /** Fix frames where the tracker mixed up left and right limbs (default true). */
  fixSwaps?: boolean;
  /** Sharpen the tracker's 3D guess with where the picture shows each point (default true). */
  lift?: boolean;
  /** Apply the mannequin's joint limits (default true). */
  limits?: boolean;
  /** Re-solve parts over a range with their own smoothing; the rest keeps the main settings. */
  reruns?: MocapRerun[];
}
export type MocapPart = "arms" | "legs" | "torso" | "head";
export interface MocapRerun { part: MocapPart; from: number; to: number; smoothing: number }

/** How sure the tracker was, per frame, per body part (0..1). */
export interface MocapConfidence { torso: number[]; head: number[]; armL: number[]; armR: number[]; legL: number[]; legR: number[]; found: boolean[] }

export interface MocapResult {
  /** The mannequin the motion is on (rest bones) and its frames, ready for `retargetClip` / Copy from…. */
  bones: RigBone[];
  frames: SourceFrame[];
  fps: number;
  /** Frames in the track that frame 0 of the result came from. */
  range: [number, number];
  /** The clean-up pass (limits, planted feet) on the mannequin: joint positions per frame, for previews and checks. */
  clip: RetargetClip;
  /** Planted feet, frames of the result (inclusive). */
  plants: { side: "L" | "R"; start: number; end: number }[];
  confidence: MocapConfidence;
  /** Your leg length as tracked (metres) and the scale used for root motion. */
  legLength: number; scale: number;
  /** Floor's up direction in camera space and how far the camera was tilted from level (degrees). */
  up: Vec3; tilt: number;
  /** What set the floor: the planted feet ("floor", or "line" when they only covered a line), standing straight, or the camera taken as level. */
  level: "floor" | "line" | "standing" | "camera";
  warnings: string[];
}
export type MocapError = { error: string };

// ---------------------------------------------------------------- the solve
type Pts = Vec3[]; // 33 points

/** Turn (about the up axis through `about`) applied to a pose's points. */
function yawPts(p: Pts, about: Vec3, q: Quat): Pts { return p.map((v) => add(about, rotateVec(q, sub(v, about)))); }

/** Rotation taking rest axes (a0 primary, s0 secondary) to wanted axes (a primary, s secondary). */
function aimBasis(a0: Vec3, s0: Vec3, a: Vec3, s: Vec3): Quat {
  const x0 = norm(a0); const y0 = norm(perp(s0, x0)); const z0 = cross(x0, y0);
  let x = norm(a); if (len(x) < 0.5) x = x0;
  let y = norm(perp(s, x)); if (len(y) < 0.5) y = norm(perp(y0, x)); if (len(y) < 0.5) y = norm(perp([0, 1, 0], x));
  const z = cross(x, y);
  return quatNormalize(quatMul(quatFromBasis(x, y, z), quatConj(quatFromBasis(x0, y0, z0))));
}

/** Camera translation (camera axes) that puts hip-centred points where the picture shows them. */
export function solveRoot(world: Pts, image: readonly number[], vis: readonly number[], aspect: number, fovDeg: number): Vec3 | null {
  // Pixel coordinates scaled so the picture is `aspect` wide and 1 high; focal length in those units.
  const f = aspect / 2 / Math.tan((fovDeg * Math.PI) / 360);
  // Normal equations for [tx, ty, tz]: tx − a·tz = a·Z − X, ty − b·tz = b·Z − Y.
  const A = [0, 0, 0, 0, 0, 0, 0, 0, 0]; const B = [0, 0, 0]; let used = 0;
  const row = (r: [number, number, number], rhs: number, w: number) => { for (let i = 0; i < 3; i++) { B[i]! += w * r[i]! * rhs; for (let j = 0; j < 3; j++) A[i * 3 + j]! += w * r[i]! * r[j]!; } };
  for (let i = 11; i < 33; i++) {
    const w = vis[i]!; if (w < 0.5) continue;
    const a = ((image[i * 3]! - 0.5) * aspect) / f, b = (image[i * 3 + 1]! - 0.5) / f;
    const P = world[i]!;
    row([1, 0, -a], a * P[2] - P[0], w); row([0, 1, -b], b * P[2] - P[1], w); used++;
  }
  if (used < 4) return null;
  // Solve the 3×3 system (Cramer).
  const m = A; const det = m[0]! * (m[4]! * m[8]! - m[5]! * m[7]!) - m[1]! * (m[3]! * m[8]! - m[5]! * m[6]!) + m[2]! * (m[3]! * m[7]! - m[4]! * m[6]!);
  if (Math.abs(det) < 1e-12) return null;
  const solve = (k: number) => { const c = [...m]; for (let r = 0; r < 3; r++) c[r * 3 + k] = B[r]!; return (c[0]! * (c[4]! * c[8]! - c[5]! * c[7]!) - c[1]! * (c[3]! * c[8]! - c[5]! * c[6]!) + c[2]! * (c[3]! * c[7]! - c[4]! * c[6]!)) / det; };
  const t: Vec3 = [solve(0), solve(1), solve(2)];
  return t[2] > 0.3 ? t : null;
}

/** Eigenvalues (largest first) and unit eigenvectors of a symmetric 3×3 matrix (Jacobi). */
export function eigenSym3(m: readonly number[]): { values: [number, number, number]; vectors: [Vec3, Vec3, Vec3] } {
  const A = [...m]; const V = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  for (let sweep = 0; sweep < 30; sweep++) {
    let off = 0; for (const [p, q] of [[0, 1], [0, 2], [1, 2]] as const) off += A[p * 3 + q]! ** 2;
    if (off < 1e-22) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]] as const) {
      const apq = A[p * 3 + q]!; if (Math.abs(apq) < 1e-30) continue;
      const th = (A[q * 3 + q]! - A[p * 3 + p]!) / (2 * apq); const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
      const c = 1 / Math.sqrt(t * t + 1), sn = t * c;
      for (let k = 0; k < 3; k++) { const akp = A[k * 3 + p]!, akq = A[k * 3 + q]!; A[k * 3 + p] = c * akp - sn * akq; A[k * 3 + q] = sn * akp + c * akq; }
      for (let k = 0; k < 3; k++) { const apk = A[p * 3 + k]!, aqk = A[q * 3 + k]!; A[p * 3 + k] = c * apk - sn * aqk; A[q * 3 + k] = sn * apk + c * aqk; }
      for (let k = 0; k < 3; k++) { const vkp = V[k * 3 + p]!, vkq = V[k * 3 + q]!; V[k * 3 + p] = c * vkp - sn * vkq; V[k * 3 + q] = sn * vkp + c * vkq; }
    }
  }
  const idx = [0, 1, 2].sort((i, j) => A[j * 4]! - A[i * 4]!);
  return { values: idx.map((i) => A[i * 4]!) as [number, number, number], vectors: idx.map((i) => [V[i]!, V[3 + i]!, V[6 + i]!] as Vec3) as [Vec3, Vec3, Vec3] };
}

/** Plane through a point cloud: its normal, the spread along its two in-plane axes (standard deviations, metres). */
function planeFit(pts: readonly Vec3[]): { normal: Vec3; axis: Vec3; spread: [number, number]; centre: Vec3 } | null {
  if (pts.length < 6) return null;
  const c = mul(pts.reduce(add, [0, 0, 0] as Vec3), 1 / pts.length);
  const C = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const p of pts) { const d = sub(p, c); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i * 3 + j]! += d[i]! * d[j]! / pts.length; }
  const e = eigenSym3(C);
  return { normal: e.vectors[2], axis: e.vectors[0], spread: [Math.sqrt(Math.max(0, e.values[0])), Math.sqrt(Math.max(0, e.values[1]))], centre: c };
}

/**
 * Which way is up, in the (flipped) camera space: the plane the planted feet stand on, where they
 * cover enough of the floor; else the direction from the feet to the hips while standing straight;
 * else the camera's own up (a phone on a tripod is close to level).
 */
function estimateUp(cam: readonly Pts[], vis: readonly number[][], fps: number): { up: Vec3; source: "floor" | "line" | "standing" | "camera" } {
  const n = cam.length;
  // Prior: standing straight, both legs (knee bend under 12°), the ankles-to-hips line is close to vertical.
  let prior: Vec3 = [0, 0, 0]; let count = 0;
  for (let t = 0; t < n; t++) {
    const p = cam[t]!, v = vis[t]!; if (Math.min(v[23]!, v[24]!, v[25]!, v[26]!, v[27]!, v[28]!) < 0.6) continue;
    const straight = [[23, 25, 27], [24, 26, 28]].every(([h, k, a]) => angleDeg(sub(p[k!]!, p[h!]!), sub(p[a!]!, p[k!]!)) < 12);
    if (!straight) continue;
    prior = add(prior, norm(sub(lerp3(p[23]!, p[24]!, 0.5), lerp3(p[27]!, p[28]!, 0.5)))); count++;
  }
  let up: Vec3 = [0, 1, 0]; let source: "floor" | "line" | "standing" | "camera" = "camera";
  if (count >= Math.max(5, 0.1 * n)) { const pr = norm(prior); if (angleDeg(pr, up) < 30) { up = pr; source = "standing"; } }
  // Still feet (heel and toe), their positions over the take.
  const pts: Vec3[] = [];
  for (let t = 1; t < n - 1; t++) {
    for (const ids of [[29, 31], [30, 32]] as const) {
      const v = vis[t]!; if (Math.min(v[ids[0]]!, v[ids[1]]!) < 0.5) continue;
      const c0 = lerp3(cam[t - 1]![ids[0]]!, cam[t - 1]![ids[1]]!, 0.5), c1 = lerp3(cam[t + 1]![ids[0]]!, cam[t + 1]![ids[1]]!, 0.5);
      if ((len(sub(c1, c0)) * fps) / 2 < 0.25) pts.push(cam[t]![ids[0]]!, cam[t]![ids[1]]!);
    }
  }
  let floor = pts;
  for (let iter = 0; iter < 5; iter++) {
    const fit = planeFit(floor); if (!fit) break;
    let nrm = fit.normal; if (dot(nrm, up) < 0) nrm = mul(nrm, -1);
    if (fit.spread[1] > 0.25 && fit.spread[0] > 0.3) {
      if (angleDeg(nrm, [0, 1, 0]) > 35) break;
      up = nrm; source = "floor";
    } else if (fit.spread[0] > 0.5) {
      // The feet only cover a line: up is square to it, as close to the prior as that allows.
      const u = norm(perp(up, fit.axis)); if (len(u) > 0.5) { up = u; source = "line"; }
    } else break;
    // Drop points well above the floor (a foot held still in the air) and fit again.
    const h = (p: Vec3) => dot(sub(p, fit.centre), up);
    const lows = floor.map(h).sort((x, y) => x - y); const base = lows[Math.floor(lows.length * 0.2)]!;
    const next = floor.filter((p) => h(p) < base + 0.05);
    if (next.length === floor.length || next.length < 6) break;
    floor = next;
  }
  return { up, source };
}

/** Parent of each tracked point when lifting (−1: the hip centre; −2: between the shoulders). */
const LIFT_PARENT: readonly number[] = (() => {
  const p = new Array<number>(33).fill(-2);
  const set = (child: number, parent: number) => { p[child] = parent; };
  set(23, -1); set(24, -1); set(11, 23); set(12, 24);
  for (const [sh, el, wr, pk, ix, th] of [[11, 13, 15, 17, 19, 21], [12, 14, 16, 18, 20, 22]] as const) { set(el, sh); set(wr, el); set(pk, wr); set(ix, wr); set(th, wr); }
  for (const [hp, kn, an, he, ft] of [[23, 25, 27, 29, 31], [24, 26, 28, 30, 32]] as const) { set(kn, hp); set(an, kn); set(he, an); set(ft, an); }
  return p;
})();
/** Points moved onto their line of sight: torso, limbs and head; hands and feet hang from them. */
const LIFTED = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]);
/** Points in the order they're lifted (parents first). */
const LIFT_ORDER = [23, 24, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 25, 26, 27, 28, 29, 30, 31, 32, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

/**
 * Sharpen the tracker's 3D points with its picture points. Where each point sits in the picture is
 * accurate to a few pixels, but its 3D guess can be 10–20° off per limb. So each point is moved
 * onto the line of sight through where the picture shows it, at the limb's length from its parent
 * (lengths: the clip's median, left and right averaged), on whichever side (nearer or farther)
 * the tracker's 3D guess puts it. Returns new poses (hip-centred, camera axes) and the hip centre
 * in camera space per frame.
 */
export function liftToPicture(people: readonly (PoseLandmarks | null)[], aspect: number, fovDeg: number): (PoseLandmarks | null)[] {
  const f = aspect / 2 / Math.tan((fovDeg * Math.PI) / 360);
  const W = (p: PoseLandmarks, i: number): Vec3 => [p.world[i * 3]!, p.world[i * 3 + 1]!, p.world[i * 3 + 2]!];
  const parentPos = (pts: Vec3[], i: number, hipC: Vec3): Vec3 => (LIFT_PARENT[i]! === -1 ? hipC : LIFT_PARENT[i]! === -2 ? lerp3(pts[11]!, pts[12]!, 0.5) : pts[LIFT_PARENT[i]!]!);
  // Limb lengths: median over frames where both ends are seen, then left and right averaged.
  const lens: number[][] = Array.from({ length: 33 }, () => []);
  for (const p of people) {
    if (!p) continue; const hc = lerp3(W(p, 23), W(p, 24), 0.5); const w = Array.from({ length: 33 }, (_v, i) => W(p, i));
    for (let i = 0; i < 33; i++) { const par = LIFT_PARENT[i]!; const pv = par >= 0 ? p.vis[par]! : 1; if (Math.min(p.vis[i]!, pv) > 0.6) lens[i]!.push(len(sub(w[i]!, parentPos(w, i, hc)))); }
  }
  const med = (v: number[]) => { const s = [...v].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)]! : NaN; };
  const L = lens.map(med);
  const mirror = (i: number) => { const n = POSE_LANDMARKS[i]!; const m = n.startsWith("left") ? n.replace("left", "right") : n.startsWith("right") ? n.replace("right", "left") : n === "mouthLeft" ? "mouthRight" : n === "mouthRight" ? "mouthLeft" : n; return LM[m as PoseLandmarkName]; };
  const Ls = L.map((v, i) => { const o = L[mirror(i)]!; return Number.isFinite(v) && Number.isFinite(o) ? (v + o) / 2 : Number.isFinite(v) ? v : o; });
  // Camera-space hip centre per frame, then points lifted parents-first over the whole clip, so the
  // nearer/farther choice for each point can also weigh the frames around it (a limb doesn't flip
  // depth from one frame to the next) and, for knees, which way a knee can bend.
  const n = people.length;
  const hips: (Vec3 | null)[] = people.map((p) => (p ? solveRoot(Array.from({ length: 33 }, (_v, i) => W(p, i)), p.image, p.vis, aspect, fovDeg) : null));
  const pts: (Vec3[] | null)[] = people.map((p, t) => (p && hips[t] ? new Array<Vec3>(33) : null));
  for (const i of LIFT_ORDER) {
    const cand: ([Vec3, Vec3] | null)[] = new Array(n).fill(null); const cost: [number, number][] = new Array(n).fill([0, 0]); const pars: (Vec3 | null)[] = new Array(n).fill(null);
    for (let t = 0; t < n; t++) {
      const p = people[t]; const P = pts[t]; if (!p || !P) continue;
      const par = parentPos(P, i, hips[t]!); pars[t] = par;
      const wp = LIFT_PARENT[i]! === -1 ? lerp3(W(p, 23), W(p, 24), 0.5) : LIFT_PARENT[i]! === -2 ? lerp3(W(p, 11), W(p, 12), 0.5) : W(p, LIFT_PARENT[i]!);
      const guess = add(par, sub(W(p, i), wp));
      const l = Ls[i]!;
      // Short segments (hand and foot points) keep the tracker's own 3D guess: over a few
      // centimetres, a few pixels of picture error would swing them more than the guess is off.
      if (!LIFTED.has(i) || p.vis[i]! < 0.5 || !Number.isFinite(l)) { P[i] = guess; continue; }
      const ray = norm([((p.image[i * 3]! - 0.5) * aspect) / f, (p.image[i * 3 + 1]! - 0.5) / f, 1]);
      // Points on the ray at distance l from the parent: |s·ray − par|² = l².
      const b = dot(ray, par); const c = dot(par, par) - l * l; const disc = b * b - c;
      if (disc <= 0) { P[i] = mul(ray, b); continue; } // the limb points along the line of sight
      const r = Math.sqrt(disc); const c1 = mul(ray, b - r), c2 = mul(ray, b + r);
      const gs = dot(ray, guess);
      const k: [number, number] = [((gs - (b - r)) / l) ** 2, ((gs - (b + r)) / l) ** 2];
      if (i === 25 || i === 26) {
        // A knee bends backwards only: penalise the choice that bends it forwards.
        const hip = P[i - 2]!; const left = sub(P[23]!, P[24]!); const up = sub(lerp3(P[11]!, P[12]!, 0.5), lerp3(P[23]!, P[24]!, 0.5));
        const fwd = norm(cross(left, up));
        const bendOf = (kn: Vec3) => { const thigh = norm(sub(kn, hip)); const shin = sub(add(kn, sub(W(p, i + 2), W(p, i))), kn); return dot(perp(shin, thigh), fwd) / l; };
        k[0] += 4 * Math.max(0, bendOf(c1) - 0.1) ** 2; k[1] += 4 * Math.max(0, bendOf(c2) - 0.1) ** 2;
      }
      cand[t] = [c1, c2]; cost[t] = k;
    }
    // Pick nearer/farther over runs of frames: cost of each choice plus a penalty for a jump.
    const JUMP = 2;
    let t = 0;
    while (t < n) {
      if (!cand[t]) { t++; continue; }
      let e = t; while (e + 1 < n && cand[e + 1]) e++;
      const acc: [number, number][] = []; const back: [number, number][] = [];
      for (let u = t; u <= e; u++) {
        const l = Ls[i]!; const rel = (u2: number, k2: number) => sub(cand[u2]![k2]!, pars[u2]!);
        if (u === t) { acc.push([cost[u]![0], cost[u]![1]]); back.push([0, 0]); continue; }
        const prev = acc[acc.length - 1]!; const row: [number, number] = [0, 0]; const br: [number, number] = [0, 0];
        for (let k2 = 0; k2 < 2; k2++) {
          const j0 = prev[0] + JUMP * (len(sub(rel(u, k2), rel(u - 1, 0))) / l) ** 2, j1 = prev[1] + JUMP * (len(sub(rel(u, k2), rel(u - 1, 1))) / l) ** 2;
          row[k2] = Math.min(j0, j1) + cost[u]![k2]!; br[k2] = j0 <= j1 ? 0 : 1;
        }
        acc.push(row); back.push(br);
      }
      let k2 = acc[acc.length - 1]![0] <= acc[acc.length - 1]![1] ? 0 : 1;
      for (let u = e; u >= t; u--) { pts[u]![i] = cand[u]![k2]!; k2 = back[u - t]![k2]!; }
      t = e + 1;
    }
  }
  return people.map((p, t) => {
    const P = pts[t]; if (!p) return null; if (!P) return p;
    const hc = lerp3(P[23]!, P[24]!, 0.5);
    return { world: P.flatMap((v) => sub(v, hc)), image: p.image, vis: p.vis };
  });
}

interface Cleaned { pts: Pts[]; vis: number[][]; found: boolean[] }

/** Gap-fill and smooth hip-centred points (per coordinate), with per-point visibility. */
function cleanPoints(people: (PoseLandmarks | null)[], fps: number, smoothing: number): Cleaned {
  const n = people.length; const maxGap = Math.round(0.3 * fps);
  const found = people.map((p) => !!p);
  const vis = people.map((p) => (p ? [...p.vis] : new Array(33).fill(0)));
  const pts: Pts[] = people.map(() => new Array(33));
  const { minCutoff, beta } = smoothingParams(smoothing);
  for (let i = 0; i < 33; i++) {
    const ok = people.map((p) => !!p && p.vis[i]! >= 0.35);
    // A point that is never seen clearly still uses what the tracker guessed.
    const okAll = ok.some(Boolean) ? ok : found;
    for (let c = 0; c < 3; c++) {
      const raw = people.map((p) => (p ? p.world[i * 3 + c]! : NaN));
      const filled = fillGaps(raw, okAll, maxGap);
      const sm = n > 2 ? oneEuroZeroLag(filled, fps, minCutoff, beta) : filled;
      for (let t = 0; t < n; t++) (pts[t]![i] ??= [0, 0, 0])[c] = sm[t]!;
    }
  }
  return { pts, vis, found };
}

/** World rotation of every mannequin bone for one frame of points (mannequin space: Y up, metres, hip-centred). */
function poseFrame(rig: MocapRig, p: Pts, vis: readonly number[], up: Vec3, prev: { armPole: Record<"L" | "R", Vec3>; legPole: Record<"L" | "R", Vec3> } | null): { W: Map<string, Quat>; poles: { armPole: Record<"L" | "R", Vec3>; legPole: Record<"L" | "R", Vec3> } } {
  const W = new Map<string, Quat>();
  const P = (n: PoseLandmarkName) => p[LM[n]]!;
  const mid = (a: PoseLandmarkName, b: PoseLandmarkName) => lerp3(P(a), P(b), 0.5);
  const R = rig.P;
  const restDir = (a: string, b: string) => sub(R.get(b)!, R.get(a)!);
  const hipC = mid("leftHip", "rightHip"), shC = mid("leftShoulder", "rightShoulder");
  // Pelvis and chest. The pelvis tilts with about half of the trunk's lean.
  const hipLeft = norm(sub(P("leftHip"), P("rightHip")));
  const trunk = norm(sub(shC, hipC));
  const pelvisUp = norm(lerp3(norm(perp(up, hipLeft)), norm(perp(trunk, hipLeft)), 0.45));
  const qPelvis = aimBasis([1, 0, 0], [0, 1, 0], hipLeft, pelvisUp);
  const shLeft = norm(sub(P("leftShoulder"), P("rightShoulder")));
  const qChest = aimBasis([0, 1, 0], [1, 0, 0], trunk, shLeft);
  W.set("Hips", qPelvis);
  W.set("Spine", quatSlerp(qPelvis, qChest, 0.35)); W.set("Spine1", quatSlerp(qPelvis, qChest, 0.7)); W.set("Spine2", qChest);
  // Head: ears and eyes give its left, the eyes and nose its forward.
  const restFwd = sub(add(mul(add(HEAD_POINTS.eye, HEAD_POINTS.eye), 1), HEAD_POINTS.nose), mul([0, HEAD_POINTS.ear[1] * 3, HEAD_POINTS.ear[2] * 3], 1));
  const headVis = Math.min(vis[LM.leftEar]!, vis[LM.rightEar]!, vis[LM.nose]!);
  // Rest forward has no sideways part: [0, y, z] of `restFwd`, with the eyes counted twice.
  const earC = mid("leftEar", "rightEar");
  const headLeft = norm(add(sub(P("leftEar"), P("rightEar")), sub(P("leftEye"), P("rightEye"))));
  const headFwd = sub(add(add(P("leftEye"), P("rightEye")), P("nose")), mul(earC, 3));
  // A head the tracker barely sees follows the chest.
  const qHead = headVis > 0.15 ? aimBasis([1, 0, 0], [0, restFwd[1], restFwd[2]], headLeft, headFwd) : qChest;
  W.set("Neck", quatSlerp(qChest, qHead, 0.5)); W.set("Head", qHead);
  const poles = { armPole: { L: [0, 0, 1] as Vec3, R: [0, 0, 1] as Vec3 }, legPole: { L: [0, 0, 1] as Vec3, R: [0, 0, 1] as Vec3 } };
  for (const S of ["L", "R"] as const) {
    const side = S === "L" ? "left" : "right"; const Bn = S === "L" ? "Left" : "Right";
    const sh = P(`${side}Shoulder`), el = P(`${side}Elbow`), wr = P(`${side}Wrist`);
    const idx = P(`${side}Index`), pk = P(`${side}Pinky`);
    const uDir = norm(sub(el, sh)), fDir = norm(sub(wr, el));
    const handVis = Math.min(vis[LM[`${side}Index`]]!, vis[LM[`${side}Pinky`]]!, vis[LM[`${side}Wrist`]]!);
    // Thumb side of the hand (+Z at rest, palms down).
    const thumbSide = norm(sub(idx, pk));
    // Elbow: where the forearm bends to, when it bends enough to tell; else the thumb side; else last frame.
    const bend = angleDeg(uDir, fDir);
    const bendPole = norm(perp(fDir, uDir));
    const fallback = handVis > 0.3 && len(thumbSide) > 0.5 ? norm(perp(thumbSide, uDir)) : norm(perp(prev?.armPole[S] ?? qRot(qChest, [0, 0, 1]), uDir));
    const wB = smooth01(8, 30, bend);
    let armPole = norm(add(mul(bendPole, wB), mul(fallback, 1 - wB)));
    if (len(armPole) < 0.5) armPole = fallback;
    poles.armPole[S] = armPole;
    W.set(`${Bn}Arm`, aimBasis(restDir(`${Bn}Arm`, `${Bn}ForeArm`), [0, 0, 1], uDir, armPole));
    // Forearm: its own twist follows the thumb side (pronation), when the hand is seen.
    const foreSec = handVis > 0.3 && len(perp(thumbSide, fDir)) > 0.2 ? norm(perp(thumbSide, fDir)) : norm(perp(armPole, fDir));
    W.set(`${Bn}ForeArm`, aimBasis(restDir(`${Bn}ForeArm`, `${Bn}Hand`), [0, 0, 1], fDir, foreSec));
    const hDir = norm(sub(lerp3(idx, pk, 0.5), wr));
    W.set(`${Bn}Hand`, handVis > 0.3 && len(hDir) > 0.5 ? aimBasis(restDir(`${Bn}Hand`, `${Bn}HandMiddle1`), [0, 0, 1], hDir, thumbSide) : W.get(`${Bn}ForeArm`)!);
    W.set(`${Bn}Shoulder`, qChest);
    // Legs: the knee points where the leg bends; a straight leg turns with its foot.
    const hp = P(`${side}Hip`), kn = P(`${side}Knee`), an = P(`${side}Ankle`), he = P(`${side}Heel`), toe = P(`${side}FootIndex`);
    const tDir = norm(sub(kn, hp)), sDir = norm(sub(an, kn));
    const footFwd = norm(sub(toe, he));
    const kBend = angleDeg(tDir, sDir);
    const kneePole = norm(mul(perp(sDir, tDir), -1));
    const footPole = len(perp(footFwd, tDir)) > 0.2 ? norm(perp(footFwd, tDir)) : norm(perp(prev?.legPole[S] ?? qRot(qPelvis, [0, 0, 1]), tDir));
    const wK = smooth01(8, 25, kBend);
    let legPole = norm(add(mul(kneePole, wK), mul(footPole, 1 - wK)));
    if (len(legPole) < 0.5) legPole = footPole;
    poles.legPole[S] = legPole;
    W.set(`${Bn}UpLeg`, aimBasis(restDir(`${Bn}UpLeg`, `${Bn}Leg`), [0, 0, 1], tDir, legPole));
    const shinSec = len(perp(footFwd, sDir)) > 0.2 ? norm(perp(footFwd, sDir)) : norm(perp(legPole, sDir));
    W.set(`${Bn}Leg`, aimBasis(restDir(`${Bn}Leg`, `${Bn}Foot`), [0, 0, 1], sDir, shinSec));
    // Foot: heel→toe is its forward, the shin its up.
    const footUp = sub(kn, an);
    W.set(`${Bn}Foot`, len(footFwd) > 0.5 ? aimBasis([0, 0, 1], [0, 1, 0], footFwd, footUp) : W.get(`${Bn}Leg`)!);
  }
  return { W, poles };
}
const qRot = (q: Quat, v: Vec3) => rotateVec(q, v);

/** Per-part confidence from visibility (0 where the person wasn't found). */
function confidenceOf(c: Cleaned): MocapConfidence {
  const part = (ids: number[]) => c.vis.map((v, t) => (c.found[t] ? Math.min(...ids.map((i) => v[i]!)) : 0));
  return {
    torso: part([11, 12, 23, 24]), head: part([0, 7, 8]),
    armL: part([11, 13, 15]), armR: part([12, 14, 16]), legL: part([23, 25, 27]), legR: part([24, 26, 28]),
    found: c.found,
  };
}

const PART_BONES: Record<MocapPart, RegExp> = {
  arms: /^(Left|Right)(Shoulder|Arm|ForeArm|Hand)$/, legs: /^(Left|Right)(UpLeg|Leg|Foot|ToeBase)$/,
  torso: /^(Hips|Spine\d?)$/, head: /^(Neck|Head)$/,
};

interface RawSolve { frames: SourceFrame[]; ground: number; hipsY: number[]; plantsFrom: Vec3[][] }

/**
 * Turn a clip's tracking into body motion on the mannequin. `track` is the tracker's output for
 * the clip; the result's frames are at the clip's own frame rate.
 */
const DEPTH_CACHE = new WeakMap<PoseTrack, { model: DepthModel | DepthModel[]; byKey: Map<string, (PoseLandmarks | null)[]> }>();

export function solveMocap(track: PoseTrack, opts: MocapOptions = {}): MocapResult | MocapError {
  const fps = track.fps > 0 ? track.fps : 30;
  const nAll = track.frames.length;
  if (nAll < 2) return { error: "The clip is too short to capture." };
  const [a, b] = opts.range ? [clamp(Math.round(opts.range[0]), 0, nAll - 1), clamp(Math.round(opts.range[1]), 0, nAll - 1)] : [0, nAll - 1];
  if (b - a < 2) return { error: "Pick a longer range to capture." };
  const aspect = track.width > 0 && track.height > 0 ? track.width / track.height : 16 / 9;
  const followed = followPerson(track, opts.person).slice(a, b + 1);
  const unswapped = opts.fixSwaps === false ? followed : fixSwaps(followed);
  // The depth model is the slow step (about a second a minute of video): kept per track and choice of person and range.
  let modelled = unswapped;
  if (opts.depthModel) {
    const key = JSON.stringify([a, b, opts.person ?? null, opts.fixSwaps ?? true, opts.fov ?? 70]);
    let per = DEPTH_CACHE.get(track); if (!per || per.model !== opts.depthModel) { per = { model: opts.depthModel, byKey: new Map() }; DEPTH_CACHE.set(track, per); }
    modelled = per.byKey.get(key) ?? liftWithModel(unswapped, aspect, opts.fov ?? 70, opts.depthModel);
    per.byKey.set(key, modelled);
  }
  // The depth model already agrees with the picture; snapping its points onto the picture again only adds the picture's noise.
  const people = opts.lift === false || (opts.depthModel && opts.lift !== true) ? modelled : liftToPicture(modelled, aspect, opts.fov ?? 70);
  const foundCount = people.filter(Boolean).length;
  if (foundCount < Math.max(3, 0.2 * people.length)) return { error: "No one was found in enough of the clip. Make sure your whole body is in the picture." };
  const warnings: string[] = [];
  if (foundCount < people.length * 0.8) warnings.push(`You were out of view for ${Math.round(100 - (100 * foundCount) / people.length)}% of the range; those frames are filled in and marked red.`);
  const smoothing = opts.smoothing ?? 0.5;
  const rig = mocapRig();
  const solveWith = (sm: number) => solveRaw(track, people, fps, sm, opts, rig);
  const base = solveWith(smoothing);
  if ("error" in base) return base;
  // Re-runs: a part over a range with its own smoothing, eased in and out.
  for (const rr of opts.reruns ?? []) {
    const alt = solveWith(rr.smoothing); if ("error" in alt) continue;
    const f0 = clamp(Math.round(rr.from) - a, 0, base.raw.frames.length - 1), f1 = clamp(Math.round(rr.to) - a, 0, base.raw.frames.length - 1);
    const ease = Math.max(1, Math.round(fps * 0.2));
    for (let t = Math.max(0, f0 - ease); t <= Math.min(base.raw.frames.length - 1, f1 + ease); t++) {
      const w = t < f0 ? smooth01(f0 - ease - 1, f0, t) : t > f1 ? 1 - smooth01(f1, f1 + ease + 1, t) : 1;
      const fr = base.raw.frames[t]!; const al = alt.raw.frames[t]!;
      for (const name of Object.keys(fr.rot)) if (PART_BONES[rr.part].test(name) && al.rot[name]) fr.rot[name] = quatSlerp(fr.rot[name]!, al.rot[name]!, w);
      if (rr.part === "torso" && fr.hips && al.hips) fr.hips = lerp3(fr.hips, al.hips, w);
    }
  }
  const { raw, cleaned, legLength, scale, up, tilt, level } = base;
  // Planted feet, from the mannequin's own feet.
  const plants = opts.lockFeet === false ? [] : findPlants(rig, raw.frames, fps, opts.footSensitivity ?? 0.5);
  const clip = retargetClip(
    { bones: rig.bones, frames: raw.frames },
    { bones: rig.bones },
    { fps, inPlace: !!opts.inPlace, faceForward: false, contacts: opts.lockFeet !== false, footContacts: plants, limits: opts.limits !== false, clearance: true },
  );
  if ("error" in clip) return { error: clip.error };
  warnings.push(...clip.warnings);
  const frames: SourceFrame[] = clip.rot.map((rot, t) => {
    const r: Record<string, Quat> = {};
    clip.bones.forEach((nm, i) => { r[nm] = rot[i]!; });
    return { rot: r, hips: clip.hipsPos[t]! };
  });
  return { bones: rig.bones, frames, fps, range: [a, b], clip, plants, confidence: confidenceOf(cleaned), legLength, scale, up, tilt, level, warnings };
}

function solveRaw(track: PoseTrack, people: (PoseLandmarks | null)[], fps: number, smoothing: number, opts: MocapOptions, rig: MocapRig):
  { raw: RawSolve; cleaned: Cleaned; legLength: number; scale: number; up: Vec3; tilt: number; level: MocapResult["level"] } | MocapError {
  const n = people.length;
  const cleaned = cleanPoints(people, fps, smoothing);
  // ---- where the person is: camera-space hip centre per frame
  const aspect = track.width > 0 && track.height > 0 ? track.width / track.height : 16 / 9;
  const fov = opts.fov ?? 70;
  const rootRaw: (Vec3 | null)[] = people.map((p, t) => (p ? solveRoot(cleaned.pts[t]!, p.image, p.vis, aspect, fov) : null));
  const okRoot = rootRaw.map((r) => !!r);
  if (!okRoot.some(Boolean)) return { error: "Couldn't place you in the room: too little of your body was visible." };
  const { minCutoff, beta } = smoothingParams(Math.max(smoothing, 0.6));
  const root: Vec3[] = people.map(() => [0, 0, 0]);
  for (let c = 0; c < 3; c++) {
    const raw = rootRaw.map((r) => (r ? r[c]! : NaN));
    const filled = fillGaps(raw, okRoot, Math.round(0.3 * fps));
    // Depth is the tracker's least certain guess: smooth it harder.
    const sm = n > 2 ? oneEuroZeroLag(filled, fps, c === 2 ? minCutoff * 0.5 : minCutoff, c === 2 ? beta * 0.5 : beta) : filled;
    for (let t = 0; t < n; t++) root[t]![c] = sm[t]!;
  }
  // ---- camera space (y down, z away) → mannequin-like space (y up, +z toward the camera)
  const flip = (v: Vec3): Vec3 => [v[0], -v[1], -v[2]];
  const cam: Pts[] = cleaned.pts.map((p, t) => p.map((v) => flip(add(v, root[t]!))));
  // ---- the floor
  const { up, source: levelSource } = estimateUp(cam, cleaned.vis, fps);
  const tilt = angleDeg(up, [0, 1, 0]);
  // Level the scene: a turn taking `up` to +Y that keeps the camera's sideways axis as level as it can.
  const level = (() => {
    const z = norm(perp([0, 0, 1], up)); const x = cross(up, z);
    return quatConj(quatFromBasis(x, up, len(z) > 0.5 ? z : [0, 0, 1]));
  })();
  let lev: Pts[] = cam.map((p) => p.map((v) => rotateVec(level, v)));
  // Facing offset: turn the whole take about the vertical through where it starts.
  if (opts.facing) {
    const q = quatFromAxisAngle([0, 1, 0], opts.facing); const c0 = lerp3(lev[0]![23]!, lev[0]![24]!, 0.5);
    lev = lev.map((p) => yawPts(p, [c0[0], 0, c0[2]], q));
  }
  // Floor height: the lowest points the feet reach, most of the time.
  const lows = lev.map((p) => Math.min(...[27, 28, 29, 30, 31, 32].map((i) => p[i]![1])));
  const sortedLows = [...lows].sort((x, y) => x - y); const ground = sortedLows[Math.floor(sortedLows.length * 0.05)]!;
  // Your leg length → scale to the mannequin.
  const legs: number[] = [];
  cleaned.pts.forEach((p, t) => { for (const [h, k, an] of [[23, 25, 27], [24, 26, 28]] as const) { const v = cleaned.vis[t]!; if (Math.min(v[h]!, v[k]!, v[an]!) > 0.6) legs.push(len(sub(p[k]!, p[h]!)) + len(sub(p[an]!, p[k]!))); } });
  legs.sort((x, y) => x - y);
  const legLength = legs.length ? legs[Math.floor(legs.length / 2)]! : 0.85;
  // Mannequin "leg" measured hip joint→ankle; the tracker's hip points sit on the same joints.
  const scale = opts.heightMatch === false ? 1 : rig.legLength / legLength;
  // ---- pose every frame
  const frames: SourceFrame[] = []; const hipsY: number[] = [];
  let prevPoles: ReturnType<typeof poseFrame>["poles"] | null = null;
  const hipsRest = rig.P.get("Hips")!; const upLegMid = lerp3(rig.P.get("LeftUpLeg")!, rig.P.get("RightUpLeg")!, 0.5);
  const pelvisOff = sub(hipsRest, upLegMid);
  for (let t = 0; t < n; t++) {
    const p = lev[t]!;
    const hipC = lerp3(p[23]!, p[24]!, 0.5);
    const { W, poles } = poseFrame(rig, p, cleaned.vis[t]!, [0, 1, 0], prevPoles);
    prevPoles = poles;
    // Local rotations (the mannequin's rest rotations are all identity, so local = parent⁻¹ · world).
    const rot: Record<string, Quat> = {};
    const world = new Map<string, Quat>();
    for (const bn of rig.bones) {
      const pw = bn.parent ? world.get(bn.parent)! : ID;
      const w = W.get(bn.name) ?? pw;
      world.set(bn.name, w);
      rot[bn.name] = quatNormalize(quatMul(quatConj(pw), w));
    }
    // Hips joint sits above the tracked hip centre, inside the pelvis.
    const hipsPos = add(mul([hipC[0], hipC[1] - ground, hipC[2]], scale), rotateVec(W.get("Hips")!, pelvisOff));
    frames.push({ rot, hips: hipsPos });
    hipsY.push(hipsPos[1]);
  }
  // Ground the mannequin: its lowest foot reaches the floor most of the time (the tracker's foot
  // points and the mannequin's soles differ by a few centimetres).
  const lowM = frames.map((f) => lowestFoot(rig, f));
  const sorted = [...lowM].sort((x, y) => x - y); const g = sorted[Math.floor(sorted.length * 0.05)]!;
  for (const f of frames) f.hips = [f.hips![0], f.hips![1] - g, f.hips![2]];
  return { raw: { frames, ground, hipsY, plantsFrom: [] }, cleaned, legLength, scale, up, tilt, level: levelSource };
}

/** Forward kinematics of the mannequin for one frame: world joint positions by bone name. */
export function mannequinJoints(bones: readonly RigBone[], f: SourceFrame): Map<string, Vec3> {
  const W = new Map<string, Quat>(); const P = new Map<string, Vec3>();
  for (const b of bones) {
    const pw = b.parent ? W.get(b.parent)! : ID; const pp = b.parent ? P.get(b.parent)! : ([0, 0, 0] as Vec3);
    const l = f.rot[b.name] ?? b.rot ?? ID;
    W.set(b.name, quatMul(pw, l));
    P.set(b.name, b.parent ? add(pp, rotateVec(pw, b.pos ?? [0, 0, 0])) : (f.hips ?? b.pos ?? [0, 0, 0]));
  }
  return P;
}
/** Height of the lowest sole point (ankle less its rest height, or the toe), mannequin space. */
function lowestFoot(rig: MocapRig, f: SourceFrame): number {
  const P = mannequinJoints(rig.bones, f);
  const ankleRest = rig.P.get("LeftFoot")![1];
  return Math.min(P.get("LeftFoot")![1] - ankleRest, P.get("RightFoot")![1] - ankleRest, P.get("LeftToe_End")![1], P.get("RightToe_End")![1]);
}

/**
 * Planted feet: low and nearly still for 3+ frames. `sensitivity` 0…1 (0.5 default) widens how
 * high and how fast a foot may be and still count as planted.
 */
export function findPlants(rig: MocapRig, frames: readonly SourceFrame[], fps: number, sensitivity = 0.5): { side: "L" | "R"; start: number; end: number }[] {
  const n = frames.length; const s = clamp(sensitivity, 0, 1);
  const hipH = rig.P.get("Hips")![1];
  const maxH = (0.035 + 0.07 * s) * hipH; const maxV = (0.18 + 0.4 * s) * hipH;
  const J = frames.map((f) => mannequinJoints(rig.bones, f));
  const ankleRest = rig.P.get("LeftFoot")![1];
  const out: { side: "L" | "R"; start: number; end: number }[] = [];
  for (const S of ["L", "R"] as const) {
    const Bn = S === "L" ? "Left" : "Right";
    const sole = (t: number) => { const P = J[t]!; const a = P.get(`${Bn}Foot`)!, toe = P.get(`${Bn}ToeBase`)!; return { h: Math.min(a[1] - ankleRest, toe[1]), at: lerp3(a, toe, 0.5) }; };
    const flags: boolean[] = [];
    for (let t = 0; t < n; t++) {
      const t0 = Math.max(0, t - 1), t1 = Math.min(n - 1, t + 1);
      const a = sole(t0).at, b = sole(t1).at; const v = Math.hypot(b[0] - a[0], b[2] - a[2]) * fps / Math.max(1, t1 - t0);
      flags.push(sole(t).h < maxH && v < maxV);
    }
    // Close one- and two-frame breaks (tracking noise), then keep runs of 3+.
    for (let t = 1; t < n - 1; t++) if (!flags[t]) { let j = t; while (j < n && !flags[j]) j++; if (j < n && flags[t - 1] && j - t <= 2) for (let k = t; k < j; k++) flags[k] = true; t = j; }
    let st = -1;
    for (let t = 0; t <= n; t++) {
      if (t < n && flags[t]) { if (st < 0) st = t; }
      else if (st >= 0) { if (t - st >= 3) out.push({ side: S, start: st, end: t - 1 }); st = -1; }
    }
  }
  return out;
}

// ---------------------------------------------------------------- checks (proof run and tests)
/** Bones whose pointing direction the accuracy check compares, with the joint at each end. */
export const MOCAP_CHECK_BONES: readonly [string, string, string][] = [
  ["left upper arm", "LeftArm", "LeftForeArm"], ["left forearm", "LeftForeArm", "LeftHand"], ["right upper arm", "RightArm", "RightForeArm"], ["right forearm", "RightForeArm", "RightHand"],
  ["left thigh", "LeftUpLeg", "LeftLeg"], ["left shin", "LeftLeg", "LeftFoot"], ["right thigh", "RightUpLeg", "RightLeg"], ["right shin", "RightLeg", "RightFoot"],
  ["spine", "Hips", "Neck"], ["head", "Neck", "HeadTop_End"], ["left foot", "LeftFoot", "LeftToeBase"], ["right foot", "RightFoot", "RightToeBase"],
];

/**
 * Joint-angle error between two takes on the mannequin (same frame count): for each checked bone
 * and frame, the angle between where it points in the two takes, measured in the body's own frame
 * (the hip line and the vertical), so a different camera angle or a turned take doesn't count.
 */
export function mocapAngleError(a: readonly Map<string, Vec3>[], b: readonly Map<string, Vec3>[]): { median: number; p90: number; perBone: Record<string, { median: number; p90: number }>; all: number[] } {
  const frameOf = (P: Map<string, Vec3>) => { const left = norm(perp(sub(P.get("LeftUpLeg")!, P.get("RightUpLeg")!), [0, 1, 0])); const fwd = cross(left, [0, 1, 0]); return (v: Vec3): Vec3 => [dot(v, left), v[1], dot(v, fwd)]; };
  const per: Record<string, number[]> = {}; const all: number[] = [];
  const n = Math.min(a.length, b.length);
  for (let t = 0; t < n; t++) {
    const fa = frameOf(a[t]!), fb = frameOf(b[t]!);
    for (const [label, j0, j1] of MOCAP_CHECK_BONES) {
      const da = fa(sub(a[t]!.get(j1)!, a[t]!.get(j0)!)), db = fb(sub(b[t]!.get(j1)!, b[t]!.get(j0)!));
      const e = angleDeg(da, db); (per[label] ??= []).push(e); all.push(e);
    }
  }
  const stats = (v: number[]) => { const s = [...v].sort((x, y) => x - y); return { median: s[Math.floor(s.length / 2)] ?? 0, p90: s[Math.floor(s.length * 0.9)] ?? 0 }; };
  const perBone: Record<string, { median: number; p90: number }> = {};
  for (const [k, v] of Object.entries(per)) perBone[k] = stats(v);
  return { ...stats(all), perBone, all };
}

/**
 * Joint-angle error, parent-relative: each checked bone's direction measured in its parent's own
 * frame (forearm in the upper arm's, shin in the thigh's, upper arm and thigh in the torso's, spine
 * in the pelvis'), so an error higher up the chain isn't counted again further down. This is the
 * plan's pass check; mocapAngleError above (body frame) is the stricter limb-direction number.
 */
export function mocapJointAngleError(a: readonly Map<string, Vec3>[], b: readonly Map<string, Vec3>[]): { median: number; p90: number; perBone: Record<string, { median: number; p90: number }>; all: number[] } {
  type Fr = (v: Vec3) => Vec3;
  const frameFrom = (yAxis: Vec3, side: Vec3): Fr => { const y = norm(yAxis); const x = norm(perp(side, y)); const z = cross(x, y); return (v) => [dot(v, x), dot(v, y), dot(v, z)]; };
  const parentOf: Record<string, [string, string] | "torso" | "pelvis"> = {
    "left upper arm": "torso", "right upper arm": "torso", "left thigh": "torso", "right thigh": "torso", head: "torso", spine: "pelvis",
    "left forearm": ["LeftArm", "LeftForeArm"], "right forearm": ["RightArm", "RightForeArm"],
    "left shin": ["LeftUpLeg", "LeftLeg"], "right shin": ["RightUpLeg", "RightLeg"],
    "left foot": ["LeftLeg", "LeftFoot"], "right foot": ["RightLeg", "RightFoot"],
  };
  const dirIn = (P: Map<string, Vec3>, label: string, j0: string, j1: string): Vec3 => {
    const side = sub(P.get("LeftUpLeg")!, P.get("RightUpLeg")!);
    const par = parentOf[label]!;
    const fr = par === "pelvis" ? frameFrom([0, 1, 0], side) : par === "torso" ? frameFrom(sub(P.get("Neck")!, P.get("Hips")!), side) : frameFrom(sub(P.get(par[1])!, P.get(par[0])!), side);
    return fr(sub(P.get(j1)!, P.get(j0)!));
  };
  const per: Record<string, number[]> = {}; const all: number[] = [];
  const n = Math.min(a.length, b.length);
  for (let t = 0; t < n; t++) for (const [label, j0, j1] of MOCAP_CHECK_BONES) {
    const e = angleDeg(dirIn(a[t]!, label, j0, j1), dirIn(b[t]!, label, j0, j1)); (per[label] ??= []).push(e); all.push(e);
  }
  const stats = (v: number[]) => { const s = [...v].sort((x, y) => x - y); return { median: s[Math.floor(s.length / 2)] ?? 0, p90: s[Math.floor(s.length * 0.9)] ?? 0 }; };
  const perBone: Record<string, { median: number; p90: number }> = {};
  for (const [k, v] of Object.entries(per)) perBone[k] = stats(v);
  return { ...stats(all), perBone, all };
}

/** A take's joints per frame from its frames (for checks and previews). */
export function mocapJoints(bones: readonly RigBone[], frames: readonly SourceFrame[]): Map<string, Vec3>[] {
  return frames.map((f) => mannequinJoints(bones, f));
}

// ---------------------------------------------------------------- synthetic landmarks (tests, proof run)
/** World positions and rotations of every mannequin bone for one frame. */
export function mannequinPose(bones: readonly RigBone[], f: SourceFrame): { P: Map<string, Vec3>; W: Map<string, Quat> } {
  const W = new Map<string, Quat>(); const P = new Map<string, Vec3>();
  for (const b of bones) {
    const pw = b.parent ? W.get(b.parent)! : ID; const pp = b.parent ? P.get(b.parent)! : ([0, 0, 0] as Vec3);
    W.set(b.name, quatMul(pw, f.rot[b.name] ?? b.rot ?? ID));
    P.set(b.name, b.parent ? add(pp, rotateVec(pw, b.pos ?? [0, 0, 0])) : (f.hips ?? b.pos ?? [0, 0, 0]));
  }
  return { P, W };
}

/**
 * Where the tracker's 33 points sit on the mannequin in a pose (mannequin space), for tests and the
 * proof run's ground truth. Points match what the tracker is trained on: knuckles for index and
 * pinky, the thumb's middle joint, heel and big-toe tip.
 */
export function mannequinLandmarks(rig: MocapRig, f: SourceFrame): Vec3[] {
  const { P, W } = mannequinPose(rig.bones, f); const H = rig.height;
  const at = (bone: string, off: Vec3) => add(P.get(bone)!, rotateVec(W.get(bone)!, off));
  const head = (o: Vec3, sx: number) => at("Head", [o[0] * H * sx, o[1] * H, o[2] * H]);
  const out: Vec3[] = new Array(33);
  out[LM.nose] = head(HEAD_POINTS.nose, 1);
  for (const [sx, side] of [[1, "left"], [-1, "right"]] as const) {
    const Bn = sx > 0 ? "Left" : "Right";
    const eye = head(HEAD_POINTS.eye, sx);
    out[LM[`${side}Eye`]] = eye;
    out[LM[`${side}EyeInner`]] = add(eye, rotateVec(W.get("Head")!, [-0.009 * H * sx, 0, 0]));
    out[LM[`${side}EyeOuter`]] = add(eye, rotateVec(W.get("Head")!, [0.009 * H * sx, 0, 0]));
    out[LM[`${side}Ear`]] = head(HEAD_POINTS.ear, sx);
    out[sx > 0 ? LM.mouthLeft : LM.mouthRight] = head(HEAD_POINTS.mouth, sx);
    out[LM[`${side}Shoulder`]] = P.get(`${Bn}Arm`)!;
    out[LM[`${side}Elbow`]] = P.get(`${Bn}ForeArm`)!;
    out[LM[`${side}Wrist`]] = P.get(`${Bn}Hand`)!;
    out[LM[`${side}Pinky`]] = P.get(`${Bn}HandPinky1`)!;
    out[LM[`${side}Index`]] = P.get(`${Bn}HandIndex1`)!;
    out[LM[`${side}Thumb`]] = P.get(`${Bn}HandThumb2`)!;
    out[LM[`${side}Hip`]] = P.get(`${Bn}UpLeg`)!;
    out[LM[`${side}Knee`]] = P.get(`${Bn}Leg`)!;
    out[LM[`${side}Ankle`]] = P.get(`${Bn}Foot`)!;
    const ankleH = rig.P.get(`${Bn}Foot`)![1];
    out[LM[`${side}Heel`]] = at(`${Bn}Foot`, [0, -ankleH + 0.012 * H, -0.03 * H]);
    out[LM[`${side}FootIndex`]] = P.get(`${Bn}Toe_End`)!;
  }
  return out;
}

/** A simple pinhole camera in mannequin space (Y up): where it stands and what it looks at. */
export interface MocapCamera { eye: Vec3; target: Vec3; fov: number; width: number; height: number }
/** Camera axes (rows: right, down, forward) for a camera in mannequin space. */
export function cameraBasis(cam: MocapCamera): [Vec3, Vec3, Vec3] {
  const fwd = norm(sub(cam.target, cam.eye)); let right = norm(cross(fwd, [0, 1, 0])); if (len(right) < 0.5) right = [1, 0, 0];
  const down = cross(fwd, right);
  return [right, down, fwd];
}
/** Project a frame's points as the tracker would report them: hip-centred world points in camera axes, and picture positions. */
export function projectLandmarks(points: readonly Vec3[], cam: MocapCamera, vis = 1): PoseLandmarks {
  const [r, d, f] = cameraBasis(cam);
  const toCam = (v: Vec3): Vec3 => [dot(v, r), dot(v, d), dot(v, f)];
  const hipC = lerp3(points[LM.leftHip]!, points[LM.rightHip]!, 0.5);
  const fx = cam.width / 2 / Math.tan((cam.fov * Math.PI) / 360);
  const world: number[] = [], image: number[] = [];
  for (const p of points) {
    world.push(...toCam(sub(p, hipC)));
    const c = toCam(sub(p, cam.eye));
    image.push((cam.width / 2 + (fx * c[0]) / c[2]) / cam.width, (cam.height / 2 + (fx * c[1]) / c[2]) / cam.height, c[2] - toCam(sub(hipC, cam.eye))[2]);
  }
  return { world, image, vis: points.map(() => vis) };
}

// ---------------------------------------------------------------- engine service
/** The tracker download: pinned runtime and model, fetched once into the app's data folder. */
export interface MocapEngineState { installed: boolean; downloading: boolean; version: string; downloadBytes: number }

/** Motion capture in the engine (stage 1: body). */
export interface MocapService {
  status(): Promise<MocapEngineState>;
  /** Download and check the runtime and model. Progress in bytes. */
  install(onProgress?: (received: number, total: number) => void): Promise<void>;
  remove(): Promise<void>;
  /**
   * Track one person through a video asset between two source times (seconds), on a copy scaled
   * to about 720p, every frame at `fps`. Tracks are cached per asset and range, so re-solving
   * never tracks again. `onProgress` reports the share done and frames a second on this computer.
   */
  track(mediaId: string, opts: { start: number; end: number; fps: number; signal?: AbortSignal; onProgress?: (fraction: number, fps: number) => void }): Promise<PoseTrack>;
  /** Apex Edit's depth model, shipped with the app (null when it can't be read). */
  depthModel?(): Promise<DepthModel | null>;
}
