/**
 * Camera shot presets for 3D scenes (the shots in docs/REFERENCE-STYLE.md):
 * a camera locked to a weapon, a camera riding on a vehicle, a low tracking
 * shot and a shallow-focus close-up. Each preset is placed in world space
 * around the subject's current pose, then converted into the offset the
 * engine expects (bone space for bone attachments, parent space otherwise).
 */
import type { CameraObject, EmptyObject, MediaAsset, ModelObject, ObjectWorldPose, Vec3 } from "@apex/contract";
import { constant } from "@apex/contract";
import { newCamera, newEmpty, transform3D } from "./factory";

export type CameraShotKind = "gun" | "vehicle" | "lowTracking" | "closeUp";

export const CAMERA_SHOTS: { kind: CameraShotKind; label: string; hint: string }[] = [
  { kind: "gun", label: "Gun-locked camera", hint: "Rides on the weapon (or right hand) bone, looking over it" },
  { kind: "vehicle", label: "Vehicle-mounted camera", hint: "Fixed to the side of the vehicle, looking forward" },
  { kind: "lowTracking", label: "Low tracking shot", hint: "Low to the ground, moves with the subject and keeps it framed" },
  { kind: "closeUp", label: "Close-up (shallow focus)", hint: "85 mm, f/2, focus locked on the eyes, follows the subject" },
];

/** Looks up a world pose (the engine's SceneViewport.getWorldPose). */
export type PoseLookup = (objectId: string, bone?: string) => ObjectWorldPose | null;

export interface ShotResult {
  /** Objects to add, in order (a helper empty first, when one is needed). */
  objects: (CameraObject | EmptyObject)[];
  camera: CameraObject;
}

/* ---------------- bone picking ---------------- */

const norm = (s: string) => s.toLowerCase().replace(/^(mixamorig\d*:?|bip0?1[ _]|armature[|:])/, "").replace(/[\s_.:-]/g, "");

/** First part name matching any pattern, in pattern order. */
export function findPart(parts: string[], patterns: RegExp[]): string | undefined {
  for (const re of patterns) {
    const hit = parts.find((p) => re.test(norm(p)));
    if (hit) return hit;
  }
  return undefined;
}

export const WEAPON_BONES = [/^(weapon|gun|rifle|pistol|firearm)/, /(weapon|gun|rifle|pistol)/, /^(right|r)hand$/, /^hand(right|r)$/, /righthand/, /^(right|r)wrist$/, /rightwrist|wristr$/, /^(right|r)forearm$/];
export const HIP_BONES = [/^(hips|pelvis)$/, /^(hip|pelvis|root)/, /hips|pelvis/];
export const HEAD_BONES = [/^head$/, /^head(?!top|end)/, /head(?!top|end)/, /^neck$/];

/* ---------------- small rotation maths (3x3 row-major) ---------------- */

type M3 = [number, number, number, number, number, number, number, number, number];
const DEG = Math.PI / 180;

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

export function quatToM3([x, y, z, w]: [number, number, number, number]): M3 {
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
  ];
}
const mulM3 = (a: M3, b: M3): M3 => {
  const o = new Array<number>(9).fill(0) as M3;
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3]! * b[c]! + a[r * 3 + 1]! * b[3 + c]! + a[r * 3 + 2]! * b[6 + c]!;
  return o;
};
const transpose = (m: M3): M3 => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
const apply = (m: M3, v: Vec3): Vec3 => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];

/** Euler XYZ (degrees) of a rotation matrix, matching three.js's "XYZ" order. */
export function m3ToEulerXYZ(m: M3): Vec3 {
  const m13 = Math.max(-1, Math.min(1, m[2]));
  const y = Math.asin(m13);
  let x: number, z: number;
  if (Math.abs(m13) < 0.9999999) { x = Math.atan2(-m[5], m[8]); z = Math.atan2(-m[1], m[0]); }
  else { x = Math.atan2(m[7], m[4]); z = 0; }
  return [x / DEG, y / DEG, z / DEG];
}
export function eulerXYZToM3([x, y, z]: Vec3): M3 {
  const cx = Math.cos(x * DEG), sx = Math.sin(x * DEG), cy = Math.cos(y * DEG), sy = Math.sin(y * DEG), cz = Math.cos(z * DEG), sz = Math.sin(z * DEG);
  const rx: M3 = [1, 0, 0, 0, cx, -sx, 0, sx, cx];
  const ry: M3 = [cy, 0, sy, 0, 1, 0, -sy, 0, cy];
  const rz: M3 = [cz, -sz, 0, sz, cz, 0, 0, 0, 1];
  return mulM3(mulM3(rx, ry), rz);
}

/** Rotation of a camera at `eye` looking at `target` (three.js convention: the camera looks down -Z). */
export function lookRotation(eye: Vec3, target: Vec3, up: Vec3 = [0, 1, 0]): M3 {
  let zA = unit(sub(eye, target));
  if (len(zA) === 0) zA = [0, 0, 1];
  let xA = cross(up, zA);
  if (len(xA) < 1e-6) xA = cross([0, 0, 1], zA);
  xA = unit(xA);
  const yA = cross(zA, xA);
  return [xA[0], yA[0], zA[0], xA[1], yA[1], zA[1], xA[2], yA[2], zA[2]];
}

/**
 * Local transform that puts a child at world (position, rotation) under a
 * parent pose. Bone attachments ignore the bone's scale (as the engine does);
 * ordinary parenting inherits it, so the child gets the inverse scale.
 */
export function localOffset(parent: ObjectWorldPose, worldPos: Vec3, worldRot: M3, viaBone: boolean): { position: Vec3; rotation: Vec3; scale: Vec3 } {
  const r = quatToM3(parent.quaternion);
  const rt = transpose(r);
  let p = apply(rt, sub(worldPos, parent.position));
  let scale: Vec3 = [1, 1, 1];
  if (!viaBone) {
    const s = parent.scale.map((v) => (Math.abs(v) > 1e-9 ? v : 1)) as Vec3;
    p = [p[0] / s[0], p[1] / s[1], p[2] / s[2]];
    scale = [1 / s[0], 1 / s[1], 1 / s[2]];
  }
  return { position: p, rotation: m3ToEulerXYZ(mulM3(rt, worldRot)), scale };
}

/* ---------------- presets ---------------- */

interface Frame { centre: Vec3; min: Vec3; max: Vec3; size: Vec3; fwd: Vec3; right: Vec3; up: Vec3 }

/**
 * Subject frame: posed bounds plus the facing direction, flattened to the
 * ground. Characters face away from their back: forward = up × (right side −
 * left side), taken from paired bones, since rigs disagree on +Z or -Z.
 * Anything else (vehicles, props) uses the glTF convention, +Z forward.
 */
function subjectFrame(pose: ObjectWorldPose, sideways?: Vec3): Frame {
  const r = quatToM3(pose.quaternion);
  const up: Vec3 = [0, 1, 0];
  let fwd = sideways && Math.hypot(sideways[0], sideways[2]) > 1e-6 ? cross(up, [sideways[0], 0, sideways[2]]) : apply(r, [0, 0, 1]);
  fwd = [fwd[0], 0, fwd[2]];
  if (len(fwd) < 1e-4) fwd = [0, 0, 1];
  fwd = unit(fwd);
  const right = unit(cross(fwd, up)); // camera-right when standing behind the subject
  const min = pose.bounds?.min ?? pose.position, max = pose.bounds?.max ?? add(pose.position, [1, 1, 1]);
  const size = sub(max, min).map((v) => Math.max(v, 1e-3)) as Vec3;
  return { centre: mul(add(min, max), 0.5), min, max, size, fwd, right, up };
}

const SIDE_BONES = ["shoulder", "upperarm", "arm", "upleg", "thigh", "upperleg", "hand", "foot"];

/** Character's right-pointing vector (right bone − left bone), from the first left/right pair found. */
export function sidewaysOf(parts: string[], pose: (bone: string) => ObjectWorldPose | null): Vec3 | undefined {
  for (const key of SIDE_BONES) {
    const left = parts.find((p) => new RegExp(`^(left|l)${key}$|^${key}(left|l)$`).test(norm(p)));
    const right = parts.find((p) => new RegExp(`^(right|r)${key}$|^${key}(right|r)$`).test(norm(p)));
    if (!left || !right) continue;
    const a = pose(left), b = pose(right);
    if (!a || !b) continue;
    const d = sub(b.position, a.position);
    if (Math.hypot(d[0], d[2]) > 1e-6) return d;
  }
  return undefined;
}

/**
 * Build a preset shot around `subject`. `unitScale` is metres per scene unit,
 * so fixed real-world offsets (a camera 35 cm behind a rifle) scale correctly.
 */
export function buildCameraShot(kind: CameraShotKind, subject: ModelObject, asset: MediaAsset | undefined, pose: PoseLookup, unitScale: number, n: number): ShotResult | { error: string } {
  const base = pose(subject.id);
  if (!base) return { error: "The subject isn't loaded yet" };
  const parts = (asset?.model?.parts ?? []).map((p) => p.name);
  const m = (metres: number) => metres / (unitScale || 1);
  const f = subjectFrame(base, sidewaysOf(parts, (b) => pose(subject.id, b)));
  const height = f.size[1];
  const cam = (name: string, focal: number) => {
    const c = newCamera(`${name} ${n}`, [0, 0, 0], [0, 0, 0], focal);
    c.near = Math.max(1e-4, m(0.02));
    c.far = Math.max(c.near * 10, m(5000));
    c.motionBlur = { enabled: true, shutterAngle: 180 };
    return c;
  };
  const place = (c: CameraObject, parent: ObjectWorldPose, eye: Vec3, rot: M3, bone?: string) => {
    const off = localOffset(parent, eye, rot, !!bone);
    c.parentId = subject.id;
    if (bone) c.parentBone = bone;
    c.transform = transform3D(off.position, off.rotation, off.scale);
  };

  // Move with the subject along the ground (its hips, for rigs with root motion), without the gait's bob and sway.
  const hipsName = findPart(parts, HIP_BONES);
  const hipsPose = hipsName ? pose(subject.id, hipsName) : null;
  const follow = (c: CameraObject, eye: Vec3, rot: M3): boolean => {
    if (!hipsName || !hipsPose) return false;
    const ref: ObjectWorldPose = { position: [hipsPose.position[0], base.position[1], hipsPose.position[2]], quaternion: base.quaternion, scale: [1, 1, 1] };
    place(c, ref, eye, rot, hipsName);
    c.groundTrack = true;
    return true;
  };

  switch (kind) {
    case "gun": {
      const bone = findPart(parts, WEAPON_BONES);
      if (!bone) return { error: "No weapon or right-hand bone found on this model" };
      const bp = pose(subject.id, bone);
      if (!bp) return { error: `Can't read the ${bone} bone` };
      const c = cam("Gun cam", 24);
      // Behind and just above the weapon, slightly to its right, looking along the subject's facing.
      const eye = add(add(add(bp.position, mul(f.fwd, -m(0.35))), mul(f.up, m(0.15))), mul(f.right, m(0.12)));
      const target = add(add(bp.position, mul(f.fwd, m(4))), mul(f.up, m(0.05)));
      place(c, bp, eye, lookRotation(eye, target), bone);
      return { objects: [c], camera: c };
    }
    case "vehicle": {
      const c = cam("Mounted cam", 24);
      // Low on the right flank, toward the rear, looking forward along the body.
      const half = mul(f.size, 0.5);
      const halfLen = Math.abs(f.fwd[0]) * half[0] + Math.abs(f.fwd[2]) * half[2];
      const halfWid = Math.abs(f.right[0]) * half[0] + Math.abs(f.right[2]) * half[2];
      const eye = add(add(add(f.centre, mul(f.right, halfWid + m(0.15))), mul(f.fwd, -halfLen * 0.55)), [0, f.min[1] + height * 0.45 - f.centre[1], 0]);
      const target = add(add(f.centre, mul(f.fwd, halfLen * 4)), mul(f.right, halfWid * 0.6));
      place(c, base, eye, lookRotation(eye, [target[0], eye[1] - height * 0.1, target[2]]));
      return { objects: [c], camera: c };
    }
    case "lowTracking": {
      const c = cam("Low tracking", 24);
      // Ground level, front-right of the subject, aimed up at it so it reads against the sky.
      const dist = Math.max(height * 1.6, m(1.5));
      const dir = unit(add(mul(f.fwd, 0.8), mul(f.right, 0.6)));
      const ground = Math.min(f.min[1], base.position[1]);
      const eye: Vec3 = [f.centre[0] + dir[0] * dist, ground + m(0.25), f.centre[2] + dir[2] * dist];
      if (!follow(c, eye, lookRotation(eye, f.centre))) place(c, base, eye, lookRotation(eye, f.centre));
      c.lookAtId = subject.id;
      return { objects: [c], camera: c };
    }
    case "closeUp": {
      const c = cam("Close-up", 85);
      c.motionBlur = { enabled: false, shutterAngle: 180 };
      const head = findPart(parts, HEAD_BONES);
      const hp = head ? pose(subject.id, head) : null;
      // Head bones sit at the base of the skull; focus a little above, on the eyes.
      const eyes: Vec3 = hp ? add(hp.position, [0, m(0.08), 0]) : [f.centre[0], f.min[1] + height * 0.85, f.centre[2]];
      // Frame about 40% of the subject's height (head and shoulders on a person), eyes on the upper third.
      const frameH = Math.max(height * 0.4, m(0.2));
      const aim = add(eyes, [0, -frameH / 6, 0]);
      const vfov = 2 * Math.atan(24 / (2 * 85));
      const dist = frameH / 2 / Math.tan(vfov / 2);
      const dir = unit(add(f.fwd, mul(f.right, 0.35)));
      const eye = add(aim, add(mul(dir, dist), [0, m(0.05), 0]));
      // Empties on the head keep the face framed and in focus as it moves.
      const onHead = (name: string, at: Vec3) => {
        const e = newEmpty(`${name} ${n}`);
        e.parentId = subject.id;
        if (hp && head) { e.parentBone = head; e.transform = transform3D(localOffset(hp, at, eulerXYZToM3([0, 0, 0]), true).position); }
        else { const off = localOffset(base, at, eulerXYZToM3([0, 0, 0]), false); e.transform = transform3D(off.position, off.rotation, off.scale); }
        return e;
      };
      const focusT = onHead("Close-up focus", eyes), aimT = onHead("Close-up aim", aim);
      if (!follow(c, eye, lookRotation(eye, aim))) c.transform = transform3D(eye, m3ToEulerXYZ(lookRotation(eye, aim)));
      c.lookAtId = aimT.id;
      c.depthOfField = { enabled: true, focusDistance: constant(len(sub(eyes, eye))), fStop: constant(2), focusTargetId: focusT.id };
      return { objects: [focusT, aimT, c], camera: c };
    }
  }
}
