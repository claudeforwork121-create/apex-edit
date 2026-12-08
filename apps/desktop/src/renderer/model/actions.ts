/**
 * Ready-made actions for humanoid characters: moving, getting up and down, talking gestures,
 * fighting, feelings, everyday tasks and short dance loops.
 *
 * Each action is a few key poses (limb directions in body space, solved onto the rig by
 * body-motion's forward kinematics with floor contact), keyed at times, plus optional root
 * motion that moves the character itself (walks go forward, jumps go up). Applied as ordinary
 * keyframes, so every action can be retimed and edited like hand-made animation.
 */
import * as THREE from "three";
import type { Flicks, ModelObject, Vec3 } from "@apex/contract";
import { evaluate, secondsToFlicks } from "@apex/contract";
import { newId } from "./factory";
import { ARMS_DOWN, FLAT_FOOT, M, POSES, Skeleton, V, addSolved, aimOf, restJoints, rigError, solve, writeKeys, type Aim, type BoneInfo, type Keys, type PoseSpec } from "./body-motion";

export type ActionGroup = "Moving" | "Up and down" | "Talking" | "Fighting" | "Feelings" | "Everyday" | "Dance";

/** Limb directions by angle: [pitch from straight down, sideways out] in degrees (+out = away from the body). */
type A2 = [number, number];
interface Shape {
  lean?: number; head?: number; tilt?: number;
  arm?: A2; fore?: A2; hand?: A2; armR?: A2; foreR?: A2; handR?: A2;
  thigh?: A2; shin?: A2; thighR?: A2; shinR?: A2; foot?: A2;
  contact?: "feet" | "seat"; seat?: number; up?: number; // up: extra hips height (m-ish, rig units scaled later)
}
interface Root { forward?: number; side?: number; up?: number; yaw?: number }
export interface ActionSpec {
  id: string; label: string; group: ActionGroup;
  /** Key poses: [seconds, shape, root motion at that key (cumulative)]. */
  keys: [number, Shape, Root?][];
  /** Loops cleanly (last key equals the first, apart from root motion). */
  loop?: boolean;
}

/** Direction from [pitch from straight down (+ forward), out from the body's mid-plane (+ toward the +X side)]. */
const dirOf = (a: A2) => { const p = (a[0] * Math.PI) / 180, o = (a[1] * Math.PI) / 180; return new THREE.Vector3(Math.sin(o), -Math.cos(p) * Math.cos(o), Math.sin(p) * Math.cos(o)).normalize(); };
const deg = (a: A2 | undefined, base: THREE.Vector3) => (a ? dirOf(a) : base);
const STAND = POSES.stand!;
/** Default arm angles at the sides. */
const SIDE: A2 = [6, 12], SIDEF: A2 = [14, 8], SIDEH: A2 = [16, 6];
const LEG: A2 = [0, 1], LEGS: A2 = [0, 1];

function toSpec(s: Shape, x: number): PoseSpec {
  // Exaggeration: angles and leans scale away from standing.
  const k = (a?: A2, d?: A2): A2 | undefined => (a ? [(d ? d[0] : 0) + (a[0] - (d ? d[0] : 0)) * x, (d ? d[1] : 0) + (a[1] - (d ? d[1] : 0)) * x] : undefined);
  const arm = k(s.arm, SIDE), fore = k(s.fore, SIDEF), hand = k(s.hand ?? s.fore, SIDEH);
  const armR = k(s.armR ?? s.arm, SIDE), foreR = k(s.foreR ?? s.fore, SIDEF), handR = k(s.handR ?? s.foreR ?? s.hand ?? s.fore, SIDEH);
  // Big exaggeration must still stay within what hips and knees can do.
  const hip = (a: A2 | undefined): A2 | undefined => (a ? [Math.max(-40, Math.min(115, a[0])), Math.max(-20, Math.min(75, a[1]))] : a);
  const thigh = hip(k(s.thigh, LEG)), thighR = hip(k(s.thighR ?? s.thigh, LEG));
  // Knees only bend one way: the shin never points further forward than the thigh.
  const knee = (sh: A2 | undefined, th: A2 | undefined): A2 | undefined => { const t = th ?? LEG; const v = sh ?? LEGS; return v[0] > t[0] ? [t[0], v[1]] : v[0] < t[0] - 150 ? [t[0] - 150, v[1]] : sh; };
  const shin = knee(k(s.shin, LEGS), thigh), shinR = knee(k(s.shinR ?? s.shin, LEGS), thighR);
  return {
    lean: (s.lean ?? 0) * x, head: (s.head ?? 0) * x, tilt: (s.tilt ?? 0) * x,
    arm: deg(arm, ARMS_DOWN.arm), fore: deg(fore, ARMS_DOWN.fore), hand: deg(hand, ARMS_DOWN.hand),
    armR: M(deg(armR, ARMS_DOWN.arm)), foreR: M(deg(foreR, ARMS_DOWN.fore)), handR: M(deg(handR, ARMS_DOWN.hand)),
    thigh: deg(thigh, STAND.thigh), shin: deg(shin, STAND.shin), foot: s.foot ? dirOf(s.foot) : FLAT_FOOT,
    thighR: M(deg(thighR, STAND.thigh)), shinR: M(deg(shinR, STAND.shin)), footR: M(s.foot ? dirOf(s.foot) : FLAT_FOOT),
    contact: s.contact ?? "feet", ...(s.seat ? { seat: s.seat } : {}), ...(s.up ? { shift: [0, s.up, 0] as [number, number, number] } : {}),
  };
}

const rep = (n: number, period: number, f: (i: number, t0: number) => [number, Shape, Root?][]): [number, Shape, Root?][] => Array.from({ length: n }, (_, i) => f(i, i * period)).flat();
const stand: Shape = {};
const guard: Shape = { lean: 8, head: -4, arm: [40, 20], fore: [160, -20], armR: [35, 18], foreR: [165, -25], thigh: [12, 8], shin: [-6, 2], thighR: [14, 4], shinR: [-8, 2] };

/** Walk-like cycle: stride angle, knee bend, arm swing, lean, period; root distance per cycle. */
function gait(stride: number, knee: number, swing: number, lean: number, period: number, dist: number, crouch = 0, back = false): [number, Shape, Root?][] {
  const d = back ? -1 : 1; const sgn = back ? -1 : 1;
  const pose = (ph: number, f: number): Shape => {
    const l = Math.sin(ph) * stride * sgn, r = -l;
    return {
      lean: lean + crouch * 0.5, head: -lean * 0.4,
      thigh: [l + crouch, 2], shin: [Math.min(l, 0) - knee * Math.max(0, Math.cos(ph)) - crouch * 1.2, 1], thighR: [r + crouch, 2], shinR: [Math.min(r, 0) - knee * Math.max(0, -Math.cos(ph)) - crouch * 1.2, 1],
      arm: [6 - l * swing, 12], fore: [20 - l * swing * 0.5 + crouch, 8], armR: [6 - r * swing, 12], foreR: [20 - r * swing * 0.5 + crouch, 8],
      seat: f,
    };
  };
  return [0, 0.25, 0.5, 0.75, 1].map((q) => [q * period, pose(q * Math.PI * 2, 0), { forward: q * dist * d }] as [number, Shape, Root]);
}

export const ACTIONS: ActionSpec[] = [
  // Moving
  { id: "idle", label: "Idle (breathing)", group: "Moving", loop: true, keys: [[0, { lean: 0, arm: [5, 12] }], [1.6, { lean: 2, head: -2, arm: [7, 13], fore: [18, 8] }], [3.2, { lean: 0, arm: [5, 12] }]] },
  { id: "walk", label: "Walk", group: "Moving", loop: true, keys: gait(24, 30, 0.9, 3, 1.1, 1.45) },
  { id: "jog", label: "Jog", group: "Moving", loop: true, keys: gait(32, 70, 1.3, 8, 0.75, 2.2).map(([t, s, r]) => [t, { ...s, fore: [85, 6], foreR: [85, 6] }, r]) },
  { id: "run", label: "Run", group: "Moving", loop: true, keys: gait(42, 95, 1.6, 14, 0.62, 3.4).map(([t, s, r]) => [t, { ...s, fore: [95, 6], foreR: [95, 6] }, r]) },
  { id: "sneak", label: "Sneak", group: "Moving", loop: true, keys: gait(20, 30, 0.4, 18, 1.5, 0.8, 30).map(([t, s, r]) => [t, { ...s, fore: [60, 10], foreR: [60, 10] }, r]) },
  { id: "walkBack", label: "Walk backward", group: "Moving", loop: true, keys: gait(20, 25, 0.6, -2, 1.2, 1.0, 0, true) },
  { id: "turnAround", label: "Turn around", group: "Moving", keys: [[0, stand], [0.35, { thigh: [15, 4], shin: [-20, 1] }, { yaw: 70 }], [0.7, { thighR: [15, 4], shinR: [-20, 1] }, { yaw: 140 }], [1.0, stand, { yaw: 180 }]] },
  { id: "stepLeft", label: "Step left", group: "Moving", keys: [[0, stand], [0.25, { thigh: [8, 22], shin: [-10, 1], tilt: -4 }, { side: 0.12 }], [0.55, { thighR: [4, 10], tilt: 2 }, { side: 0.3 }], [0.8, stand, { side: 0.35 }]] },
  { id: "stepRight", label: "Step right", group: "Moving", keys: [[0, stand], [0.25, { thighR: [8, 22], shinR: [-10, 1], tilt: 4 }, { side: -0.12 }], [0.55, { thigh: [4, 10], tilt: -2 }, { side: -0.3 }], [0.8, stand, { side: -0.35 }]] },
  // Up and down
  { id: "jump", label: "Jump in place", group: "Up and down", keys: [[0, stand], [0.35, { lean: 25, head: -12, thigh: [60, 6], shin: [-70, 2], arm: [-30, 15], fore: [-20, 10] }], [0.55, { lean: -4, arm: [160, 15], fore: [170, 10] }, { up: 0.25 }], [0.75, { arm: [120, 25], fore: [130, 20], thigh: [20, 6], shin: [-30, 2] }, { up: 0.4 }], [0.95, { lean: 8, thigh: [25, 6], shin: [-30, 2] }, { up: 0.2 }], [1.1, { lean: 22, thigh: [55, 6], shin: [-65, 2], arm: [40, 20] }, { up: 0 }], [1.5, stand, { up: 0 }]] },
  { id: "jumpForward", label: "Jump forward", group: "Up and down", keys: [[0, stand], [0.35, { lean: 30, thigh: [60, 6], shin: [-75, 2], arm: [-40, 28], fore: [-30, 20] }], [0.6, { lean: 10, arm: [150, 15], fore: [160, 10], thigh: [10, 6] }, { up: 0.3, forward: 0.4 }], [0.85, { lean: 15, thigh: [70, 6], shin: [-40, 2], arm: [100, 20] }, { up: 0.35, forward: 0.9 }], [1.1, { lean: 25, thigh: [55, 6], shin: [-65, 2], arm: [60, 20] }, { forward: 1.3 }], [1.5, stand, { forward: 1.3 }]] },
  { id: "crouch", label: "Crouch", group: "Up and down", keys: [[0, stand], [0.6, { lean: 30, head: -15, thigh: [85, 10], shin: [-80, 2], arm: [35, 15], fore: [60, 10] }]] },
  { id: "kneel", label: "Kneel (one knee)", group: "Up and down", keys: [[0, stand], [0.5, { lean: 15, thigh: [60, 6], shin: [-50, 2], thighR: [30, 4], shinR: [-60, 2] }], [1.1, { lean: 4, thigh: [90, 6], shin: [0, 2], thighR: [-5, 4], shinR: [-90, 2], arm: [35, 10], fore: [60, 10] }]] },
  { id: "sitChair", label: "Sit on a chair", group: "Up and down", keys: [[0, stand], [0.5, { lean: 30, thigh: [45, 8], shin: [-45, 2], arm: [35, 15] }], [1.1, { lean: 5, thigh: [90, 8], shin: [0, 2], arm: [25, 12], fore: [70, 10], contact: "seat", seat: 0.55 }]] },
  { id: "standChair", label: "Stand up from a chair", group: "Up and down", keys: [[0, { lean: 5, thigh: [90, 8], shin: [0, 2], arm: [25, 12], fore: [70, 10], contact: "seat", seat: 0.55 }], [0.5, { lean: 40, thigh: [80, 8], shin: [-20, 2], arm: [45, 15], contact: "seat", seat: 0.6 }], [0.9, { lean: 25, thigh: [40, 8], shin: [-40, 2] }], [1.4, stand]] },
  { id: "lieDown", label: "Lie down", group: "Up and down", keys: [[0, stand], [0.6, { lean: 30, thigh: [85, 10], shin: [-80, 2] }], [1.2, { lean: -10, thigh: [80, 6], shin: [-20, 2], contact: "seat", seat: 0.25, arm: [30, 30] }], [2.0, { lean: -80, head: -5, thigh: [88, 4], shin: [88, 2], foot: [165, 4], contact: "seat", seat: 0.2, arm: [-80, 22], fore: [-85, 16] }]] },
  { id: "getUp", label: "Get up from the floor", group: "Up and down", keys: [[0, { lean: -80, head: -5, thigh: [88, 4], shin: [88, 2], foot: [165, 4], contact: "seat", seat: 0.2, arm: [-80, 22], fore: [-85, 16] }], [0.8, { lean: 20, thigh: [110, 15], shin: [-40, 2], foot: [165, 4], contact: "seat", seat: 0.2, arm: [-20, 25], fore: [0, 20] }], [1.6, { lean: 38, head: -18, thigh: [90, 10], shin: [-80, 2], arm: [70, 10] }], [2.3, { lean: 18, thigh: [40, 6], shin: [-45, 2] }], [2.9, stand]] },
  // Talking
  { id: "wave", label: "Wave", group: "Talking", keys: [[0, stand], ...rep(3, 0.5, (_i, t) => [[0.4 + t, { armR: [120, 40], foreR: [170, 25], head: 3 }], [0.65 + t, { armR: [120, 40], foreR: [175, 60], head: 3 }]] as [number, Shape][]), [2.2, stand]] },
  { id: "point", label: "Point", group: "Talking", keys: [[0, stand], [0.4, { armR: [95, 8], foreR: [95, 4], lean: 3 }], [1.6, { armR: [95, 8], foreR: [95, 4], lean: 3 }], [2.0, stand]] },
  { id: "beckon", label: "Come here (beckon)", group: "Talking", keys: [[0, stand], ...rep(3, 0.45, (_i, t) => [[0.35 + t, { armR: [55, 15], foreR: [100, -10] }], [0.57 + t, { armR: [55, 15], foreR: [150, -10] }]] as [number, Shape][]), [1.9, stand]] },
  { id: "shrug", label: "Shrug", group: "Talking", keys: [[0, stand], [0.35, { arm: [25, 30], fore: [80, 45], head: -6, tilt: 4 }], [1.0, { arm: [25, 30], fore: [80, 45], head: -6, tilt: 4 }], [1.4, stand]] },
  { id: "nod", label: "Nod yes", group: "Talking", keys: [[0, stand], ...rep(2, 0.5, (_i, t) => [[0.2 + t, { head: 18 }], [0.45 + t, { head: -4 }]] as [number, Shape][]), [1.3, stand]] },
  { id: "headTilt", label: "Tilt head (curious)", group: "Talking", keys: [[0, stand], [0.4, { tilt: 10, head: 4 }], [1.4, { tilt: 10, head: 4 }], [1.8, stand]] },
  { id: "think", label: "Thinking (hand on chin)", group: "Talking", keys: [[0, stand], [0.5, { armR: [40, 10], foreR: [160, -50], arm: [30, 15], fore: [95, -60], head: 8 }], [2.5, { armR: [40, 10], foreR: [160, -50], arm: [30, 15], fore: [95, -60], head: 10 }], [3.0, stand]] },
  { id: "armsCrossed", label: "Arms crossed", group: "Talking", keys: [[0, stand], [0.5, { arm: [30, 18], fore: [95, -75], armR: [32, 18], foreR: [95, -80], lean: -2 }]] },
  { id: "handsHips", label: "Hands on hips", group: "Talking", keys: [[0, stand], [0.5, { arm: [25, 55], fore: [-20, -60], armR: [25, 55], foreR: [-20, -60] }]] },
  { id: "facepalm", label: "Facepalm", group: "Talking", keys: [[0, stand], [0.4, { armR: [55, 5], foreR: [165, -40], head: 20, lean: 6 }], [1.6, { armR: [55, 5], foreR: [165, -40], head: 24, lean: 8 }], [2.0, stand]] },
  { id: "clap", label: "Clap", group: "Talking", keys: [[0, stand], ...rep(4, 0.36, (_i, t) => [[0.3 + t, { arm: [45, 25], fore: [100, -30], armR: [45, 25], foreR: [100, -30] }], [0.48 + t, { arm: [45, 12], fore: [100, -62], armR: [45, 12], foreR: [100, -62] }]] as [number, Shape][]), [2.0, stand]] },
  { id: "thumbsUp", label: "Thumbs up", group: "Talking", keys: [[0, stand], [0.4, { armR: [45, 15], foreR: [120, -10] }], [1.4, { armR: [45, 15], foreR: [120, -10] }], [1.8, stand]] },
  // Fighting
  { id: "stance", label: "Fighting stance", group: "Fighting", keys: [[0, stand], [0.5, guard]] },
  { id: "jab", label: "Jab", group: "Fighting", keys: [[0, guard], [0.12, { ...guard, arm: [88, 6], fore: [90, 2], lean: 10 }], [0.3, guard]] },
  { id: "cross", label: "Cross", group: "Fighting", keys: [[0, guard], [0.15, { ...guard, armR: [88, 4], foreR: [90, 0], lean: 16, tilt: 4 }], [0.38, guard]] },
  { id: "hook", label: "Hook", group: "Fighting", keys: [[0, guard], [0.12, { ...guard, arm: [85, 55], fore: [90, -10] }], [0.24, { ...guard, arm: [88, 5], fore: [90, -70], tilt: -6, lean: 10 }], [0.45, guard]] },
  { id: "uppercut", label: "Uppercut", group: "Fighting", keys: [[0, guard], [0.12, { ...guard, armR: [20, 10], foreR: [60, 0], lean: 18, thigh: [25, 8], shin: [-30, 2] }], [0.26, { ...guard, armR: [100, 5], foreR: [170, -10], lean: -4 }], [0.5, guard]] },
  { id: "frontKick", label: "Front kick", group: "Fighting", keys: [[0, guard], [0.2, { ...guard, thighR: [95, 4], shinR: [-60, 2], lean: -8 }], [0.32, { ...guard, thighR: [95, 4], shinR: [90, 2], lean: -12 }], [0.5, { ...guard, thighR: [80, 4], shinR: [-40, 2] }], [0.75, guard]] },
  { id: "roundhouse", label: "Roundhouse kick", group: "Fighting", keys: [[0, guard], [0.2, { ...guard, thighR: [70, 55], shinR: [-60, 30], tilt: 18 }], [0.35, { ...guard, thighR: [95, 70], shinR: [95, 70], tilt: 28 }], [0.55, { ...guard, thighR: [60, 30], shinR: [-40, 10], tilt: 10 }], [0.85, guard]] },
  { id: "block", label: "Block", group: "Fighting", keys: [[0, guard], [0.15, { ...guard, arm: [70, 20], fore: [175, -30], armR: [70, 20], foreR: [175, -30], head: 10 }], [0.9, { ...guard, arm: [70, 20], fore: [175, -30], armR: [70, 20], foreR: [175, -30], head: 10 }], [1.1, guard]] },
  { id: "dodgeLeft", label: "Dodge left", group: "Fighting", keys: [[0, guard], [0.2, { ...guard, tilt: 22, lean: 12 }, { side: 0.15 }], [0.6, guard, { side: 0.15 }]] },
  { id: "dodgeRight", label: "Dodge right", group: "Fighting", keys: [[0, guard], [0.2, { ...guard, tilt: -22, lean: 12 }, { side: -0.15 }], [0.6, guard, { side: -0.15 }]] },
  { id: "hitHead", label: "Take a hit (head)", group: "Fighting", keys: [[0, stand], [0.1, { head: -30, lean: -12, arm: [40, 45], fore: [60, 40], armR: [30, 50] }, { forward: -0.05 }], [0.35, { head: -10, lean: -6, thighR: [-15, 4] }, { forward: -0.25 }], [0.9, { lean: 6, head: 8 }, { forward: -0.3 }], [1.3, stand, { forward: -0.3 }]] },
  { id: "hitBody", label: "Take a hit (body)", group: "Fighting", keys: [[0, stand], [0.12, { lean: 30, head: 12, arm: [40, 5], fore: [110, -50], armR: [40, 5], foreR: [110, -50], thigh: [25, 6], shin: [-30, 2] }, { forward: -0.1 }], [0.6, { lean: 20, head: 10, arm: [35, 8], fore: [100, -45] }, { forward: -0.2 }], [1.2, stand, { forward: -0.2 }]] },
  { id: "fallDown", label: "Fall down", group: "Fighting", keys: [[0, stand], [0.25, { lean: -20, arm: [70, 50], fore: [90, 40], thigh: [30, 6], shin: [-40, 2] }], [0.6, { lean: -40, thigh: [80, 10], shin: [-30, 2], contact: "seat", seat: 0.35, arm: [60, 60] }, { forward: -0.3 }], [1.1, { lean: -80, thigh: [70, 8], shin: [50, 2], foot: [165, 4], contact: "seat", seat: 0.2, arm: [-60, 60], fore: [-70, 50] }, { forward: -0.5 }]] },
  // Feelings
  { id: "fistPump", label: "Celebrate (fist pump)", group: "Feelings", keys: [[0, stand], ...rep(2, 0.45, (_i, t) => [[0.25 + t, { armR: [70, 20], foreR: [175, -10], lean: -4 }], [0.45 + t, { armR: [40, 25], foreR: [150, -10], lean: 4 }]] as [number, Shape][]), [1.4, stand]] },
  { id: "cheer", label: "Cheer (arms up)", group: "Feelings", keys: [[0, stand], [0.35, { arm: [165, 25], fore: [170, 15], head: -10, up: 0.02 }], [0.7, { arm: [160, 30], fore: [165, 20], head: -12 }, { up: 0.12 }], [1.0, { arm: [165, 25], fore: [170, 15], head: -10 }, { up: 0 }], [1.6, stand]] },
  { id: "bow", label: "Bow", group: "Feelings", keys: [[0, stand], [0.6, { lean: 45, head: 10 }], [1.3, { lean: 45, head: 10 }], [1.9, stand]] },
  { id: "salute", label: "Salute", group: "Feelings", keys: [[0, stand], [0.4, { armR: [80, 70], foreR: [170, -70], head: -2 }], [1.6, { armR: [80, 70], foreR: [170, -70], head: -2 }], [2.0, stand]] },
  { id: "sad", label: "Sad slump", group: "Feelings", keys: [[0, stand], [1.0, { lean: 14, head: 28, arm: [4, 6], fore: [8, 4] }]] },
  { id: "scared", label: "Scared flinch", group: "Feelings", keys: [[0, stand], [0.15, { lean: -10, head: 12, arm: [70, 25], fore: [165, -20], armR: [70, 25], foreR: [165, -20], thigh: [20, 8], shin: [-30, 2] }, { forward: -0.1 }], [1.0, { lean: -6, head: 10, arm: [60, 25], fore: [150, -20], armR: [60, 25], foreR: [150, -20] }, { forward: -0.1 }], [1.5, stand, { forward: -0.1 }]] },
  { id: "laugh", label: "Laugh", group: "Feelings", keys: [[0, stand], ...rep(4, 0.3, (_i, t) => [[0.15 + t, { lean: -8, head: -12, arm: [25, 20], fore: [80, -40] }], [0.3 + t, { lean: 6, head: 4, arm: [25, 20], fore: [80, -40] }]] as [number, Shape][]), [1.8, stand]] },
  { id: "stomp", label: "Angry stomp", group: "Feelings", keys: [[0, stand], ...rep(2, 0.6, (i, t) => [[0.25 + t, { ...(i % 2 ? { thighR: [55, 4], shinR: [-40, 2] } : { thigh: [55, 4], shin: [-40, 2] }), arm: [20, 15], fore: [60, 0], armR: [20, 15], foreR: [60, 0], lean: 8 }], [0.45 + t, { arm: [20, 15], fore: [60, 0], armR: [20, 15], foreR: [60, 0], lean: 10 }]] as [number, Shape][]), [1.6, stand]] },
  // Everyday
  { id: "pickUp", label: "Pick up", group: "Everyday", keys: [[0, stand], [0.6, { lean: 45, head: -10, thigh: [70, 8], shin: [-75, 2], armR: [80, 5], foreR: [70, 0] }], [0.9, { lean: 45, head: -10, thigh: [70, 8], shin: [-75, 2], armR: [80, 5], foreR: [100, -10] }], [1.5, { armR: [30, 10], foreR: [80, -10] }]] },
  { id: "putDown", label: "Put down", group: "Everyday", keys: [[0, { armR: [30, 10], foreR: [80, -10] }], [0.6, { lean: 45, head: -10, thigh: [70, 8], shin: [-75, 2], armR: [80, 5], foreR: [70, 0] }], [1.3, stand]] },
  { id: "throw", label: "Throw", group: "Everyday", keys: [[0, stand], [0.4, { armR: [150, 40], foreR: [200, 30], lean: -10, tilt: 8, thighR: [-10, 4] }], [0.6, { armR: [100, 10], foreR: [100, 0], lean: 18, tilt: -6, thigh: [20, 6] }], [0.9, { armR: [50, 15], foreR: [40, 10], lean: 12 }], [1.4, stand]] },
  { id: "push", label: "Push", group: "Everyday", keys: [[0, stand], [0.3, { arm: [80, 15], fore: [110, -10], armR: [80, 15], foreR: [110, -10], lean: 8 }], [0.8, { arm: [90, 12], fore: [90, -5], armR: [90, 12], foreR: [90, -5], lean: 22, thighR: [-20, 4] }, { forward: 0.2 }], [1.3, stand, { forward: 0.2 }]] },
  { id: "pull", label: "Pull", group: "Everyday", keys: [[0, stand], [0.3, { arm: [90, 12], fore: [90, -5], armR: [90, 12], foreR: [90, -5], lean: 15 }], [0.9, { arm: [40, 20], fore: [100, -20], armR: [40, 20], foreR: [100, -20], lean: -15, thigh: [20, 6], shin: [-25, 2] }, { forward: -0.2 }], [1.4, stand, { forward: -0.2 }]] },
  { id: "phone", label: "Phone call", group: "Everyday", keys: [[0, stand], [0.5, { armR: [35, 30], foreR: [170, -40], tilt: -4 }], [2.5, { armR: [35, 30], foreR: [170, -40], tilt: -5, head: 4 }], [3.0, stand]] },
  { id: "drink", label: "Drink", group: "Everyday", keys: [[0, stand], [0.5, { armR: [45, 10], foreR: [150, -35] }], [0.9, { armR: [60, 8], foreR: [170, -35], head: -18 }], [1.5, { armR: [60, 8], foreR: [170, -35], head: -20 }], [2.0, { armR: [40, 12], foreR: [100, -20] }], [2.4, stand]] },
  { id: "type", label: "Type on a keyboard", group: "Everyday", loop: true, keys: [[0, { arm: [30, 10], fore: [85, -15], armR: [30, 10], foreR: [85, -15], head: 12, lean: 5 }], [0.2, { arm: [30, 10], fore: [80, -15], armR: [30, 10], foreR: [88, -15], head: 12, lean: 5 }], [0.4, { arm: [30, 10], fore: [88, -15], armR: [30, 10], foreR: [80, -15], head: 12, lean: 5 }], [0.6, { arm: [30, 10], fore: [85, -15], armR: [30, 10], foreR: [85, -15], head: 12, lean: 5 }]] },
  { id: "lookAround", label: "Look around", group: "Everyday", keys: [[0, stand], [0.6, { tilt: 8, head: -4 }], [1.4, { tilt: -8, head: -4 }], [2.0, stand]] },
  { id: "checkWatch", label: "Check watch", group: "Everyday", keys: [[0, stand], [0.5, { arm: [40, 5], fore: [95, -55], head: 25 }], [1.6, { arm: [40, 5], fore: [95, -55], head: 25 }], [2.0, stand]] },
  // Dance
  { id: "danceBounce", label: "Dance: bounce", group: "Dance", loop: true, keys: [[0, { arm: [20, 25], fore: [70, 10], armR: [20, 25], foreR: [70, 10], thigh: [10, 8], shin: [-15, 2] }], [0.25, { arm: [35, 35], fore: [100, 10], armR: [10, 20], foreR: [50, 10], thigh: [25, 8], shin: [-35, 2], tilt: 5 }], [0.5, { arm: [20, 25], fore: [70, 10], armR: [20, 25], foreR: [70, 10], thigh: [10, 8], shin: [-15, 2] }], [0.75, { arm: [10, 20], fore: [50, 10], armR: [35, 35], foreR: [100, 10], thigh: [25, 8], shin: [-35, 2], tilt: -5 }], [1.0, { arm: [20, 25], fore: [70, 10], armR: [20, 25], foreR: [70, 10], thigh: [10, 8], shin: [-15, 2] }]] },
  { id: "danceArms", label: "Dance: arm waves", group: "Dance", loop: true, keys: [[0, { arm: [160, 30], fore: [170, 20], armR: [30, 40], foreR: [60, 30], tilt: 6 }], [0.5, { arm: [100, 60], fore: [130, 40], armR: [100, 60], foreR: [130, 40], tilt: 0 }], [1.0, { arm: [30, 40], fore: [60, 30], armR: [160, 30], foreR: [170, 20], tilt: -6 }], [1.5, { arm: [100, 60], fore: [130, 40], armR: [100, 60], foreR: [130, 40], tilt: 0 }], [2.0, { arm: [160, 30], fore: [170, 20], armR: [30, 40], foreR: [60, 30], tilt: 6 }]] },
  { id: "danceShuffle", label: "Dance: side shuffle", group: "Dance", loop: true, keys: [[0, { arm: [30, 30], fore: [90, -20], armR: [30, 30], foreR: [90, -20] }, { side: 0 }], [0.3, { thigh: [20, 25], shin: [-25, 2], tilt: -6, arm: [30, 30], fore: [90, -20], armR: [30, 30], foreR: [90, -20] }, { side: 0.15 }], [0.6, { arm: [30, 30], fore: [90, -20], armR: [30, 30], foreR: [90, -20] }, { side: 0.25 }], [0.9, { thighR: [20, 25], shinR: [-25, 2], tilt: 6, arm: [30, 30], fore: [90, -20], armR: [30, 30], foreR: [90, -20] }, { side: 0.1 }], [1.2, { arm: [30, 30], fore: [90, -20], armR: [30, 30], foreR: [90, -20] }, { side: 0 }]] },
];

export interface ActionOptions {
  /** Playback speed (1 = as authored). */
  speed?: number;
  /** "Bigger / smaller": 1 = as authored, 0.5 subtle, 1.6 big. */
  exaggeration?: number;
  /** Walks and jumps move the character itself unless this is set. */
  inPlace?: boolean;
  /** Times to play (loops repeat seamlessly; others play back to back). */
  repeat?: number;
}

/** Seconds an action takes with these options. */
export function actionSeconds(a: ActionSpec, o: ActionOptions = {}): number {
  const last = a.keys[a.keys.length - 1]![0]; return (last * Math.max(1, Math.round(o.repeat ?? 1))) / Math.max(0.1, o.speed ?? 1);
}

/** Keyframe an action on a humanoid at time t. Returns keys written, or an error. */
export function applyAction(o: ModelObject, bones: BoneInfo[], id: string, t: Flicks, opts: ActionOptions = {}): number | { error: string } {
  const a = ACTIONS.find((x) => x.id === id); if (!a) return { error: `Unknown action ${id}` };
  const sk = new Skeleton(bones); const err = rigError(sk); if (err) return { error: err };
  const speed = Math.max(0.1, opts.speed ?? 1), x = Math.max(0.2, Math.min(2, opts.exaggeration ?? 1)), reps = Math.max(1, Math.min(20, Math.round(opts.repeat ?? 1)));
  // Hip height in rig units: "up" values in shapes are in metres for a ~1 m hip height.
  const hipsY = sk.key.hips ? sk.bones.get(sk.key.hips)!.pos.length() || 1 : 1;
  const period = a.keys[a.keys.length - 1]![0];
  const seq: [number, Shape, Root][] = [];
  for (let r = 0; r < reps; r++) {
    const base: Root = r === 0 ? {} : rootAt(a, period, r);
    for (const [i, [s, shape, root]] of a.keys.entries()) {
      if (r > 0 && i === 0) continue; // shared with the previous repeat's last key
      const rr = root ?? {}; seq.push([(s + r * period) / speed, shape, { forward: (base.forward ?? 0) + (rr.forward ?? 0), side: (base.side ?? 0) + (rr.side ?? 0), up: rr.up ?? 0, yaw: (base.yaw ?? 0) + (rr.yaw ?? 0) }]);
    }
  }
  const keys: Keys = new Map();
  const travels = a.keys.some(([, , r]) => r && (r.forward || r.side || r.yaw));
  const plant = supportFoot(a);
  // Flat feet as this rig stands (thick boots and splayed feet stay on the floor), unless a shape turns them.
  const rj = restJoints(sk);
  const restFoot = (f?: string, t?: string) => (f && t && rj.get(f) && rj.get(t) ? rj.get(t)!.clone().sub(rj.get(f)!).normalize() : undefined);
  const lf = restFoot(sk.key.lFoot, sk.key.lToe), rf = restFoot(sk.key.rFoot, sk.key.rToe);
  const aimFor = (sh: Shape): Aim => { const a = aimOf(sk, specOf(sh)); if (!sh.foot) { if (lf) a.dirs[sk.key.lFoot!] = lf.clone(); if (rf) a.dirs[sk.key.rFoot!] = rf.clone(); } return a; };
  const specOf = (sh: Shape): PoseSpec => { const sp = toSpec(sh, x); if (sp.shift) sp.shift = [0, sp.shift[1] * hipsY, 0]; return sp; };
  for (let i = 0; i < seq.length; i++) {
    const [s, sh] = seq[i]!; addSolved(keys, sk, s, solve(sk, { ...aimFor(sh), ...(travels ? {} : { plant }) }));
    const nx = seq[i + 1]; if (!nx || nx[0] - s < 0.18) continue;
    // Solved in-betweens keep limbs from swinging through the body or the floor.
    const A = aimFor(sh), B = aimFor(nx[1]);
    const steps = nx[0] - s >= 0.5 ? 4 : 2;
    for (let j = 1; j < steps; j++) {
      const f = j / steps;
      const mid: Aim = { dirs: {}, contact: A.contact === B.contact ? A.contact : "feet", seat: (A.seat ?? 0.19) * (1 - f) + (B.seat ?? 0.19) * f, ...(travels ? {} : { plant }) };
      for (const n of new Set([...Object.keys(A.dirs), ...Object.keys(B.dirs)])) { const p = A.dirs[n], q = B.dirs[n]; mid.dirs[n] = p && q ? p.clone().lerp(q, f).normalize() : (p ?? q)!.clone(); }
      const ha = A.hipsShift?.y ?? 0, hb = B.hipsShift?.y ?? 0; if (ha || hb) mid.hipsShift = new THREE.Vector3(0, ha * (1 - f) + hb * f, 0);
      addSolved(keys, sk, s + (nx[0] - s) * f, solve(sk, mid));
    }
  }
  let n = writeKeys(o, keys, t, "bezier");
  if (!opts.inPlace) n += writeRoot(o, seq, t, x);
  return n;
}

/** The support foot that stays put on in-place actions: the leg whose thigh moves least. */
export function supportFoot(a: ActionSpec): "l" | "r" {
  const dev = (side: "l" | "r") => Math.max(...a.keys.map(([, sh]) => { const t = side === "l" ? sh.thigh : sh.thighR ?? sh.thigh; return t ? Math.abs(t[0]) + Math.abs(t[1] - 1) : 0; }));
  return dev("r") < dev("l") ? "r" : "l";
}

/** Root motion at the end of `reps` repeats (loops carry forward, one-shots too). */
function rootAt(a: ActionSpec, _period: number, reps: number): Root {
  const end = a.keys[a.keys.length - 1]![2] ?? {};
  return { forward: (end.forward ?? 0) * reps, side: (end.side ?? 0) * reps, yaw: (end.yaw ?? 0) * reps };
}

/** Move the character itself: forward/sideways relative to where it faces, up for jumps, and turns. */
function writeRoot(o: ModelObject, seq: [number, Shape, Root][], t: Flicks, x: number): number {
  const moves = seq.some(([, , r]) => r.forward || r.side || r.up || r.yaw); if (!moves) return 0;
  const p0 = evaluate(o.transform.position, t) as Vec3, r0 = evaluate(o.transform.rotation, t) as Vec3;
  const scale = 1; // root motion in metres for a human-sized character
  let n = 0;
  const put = (a: typeof o.transform.position, s: number, v: Vec3) => {
    const at = t + secondsToFlicks(s);
    const keep = (a.keyframes ?? []).filter((k) => Math.abs(k.t - at) > 1);
    a.keyframes = [...keep, { id: newId(), t: at, v, interp: "linear" as const }].sort((p, q) => p.t - q.t); n++;
  };
  for (const [s, , r] of seq) {
    const yaw = ((r0[1] + (r.yaw ?? 0) * Math.min(1, x)) * Math.PI) / 180; const face = ((r0[1]) * Math.PI) / 180;
    const fwd = new THREE.Vector3(Math.sin(face), 0, Math.cos(face)), left = new THREE.Vector3(Math.cos(face), 0, -Math.sin(face));
    const d = fwd.multiplyScalar((r.forward ?? 0) * scale).add(left.multiplyScalar((r.side ?? 0) * scale));
    put(o.transform.position, s, [p0[0] + d.x, p0[1] + (r.up ?? 0) * scale * x, p0[2] + d.z]);
    if (seq.some(([, , q]) => q.yaw)) put(o.transform.rotation, s, [r0[0], (yaw * 180) / Math.PI, r0[2]]);
  }
  return n;
}

/** Key poses of an action at a given size (for checks and previews). */
export function actionPoses(a: ActionSpec, exaggeration = 1): [number, PoseSpec][] { return a.keys.map(([t, sh]) => [t, toSpec(sh, exaggeration)]); }

/** Actions grouped for the browser. */
export const ACTION_GROUPS: ActionGroup[] = ["Moving", "Up and down", "Talking", "Fighting", "Feelings", "Everyday", "Dance"];
void V;
