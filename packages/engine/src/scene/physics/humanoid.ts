import { mapHumanoid, normBone, type Role } from "@apex/contract";
export { mapHumanoid, normBone, type Role };

/**
 * Humanoid rig detection for ragdolls: maps bone names from Mixamo, Unreal,
 * Unity/VRM humanoid, Blender (Rigify/DEF), 3ds Max Biped and generic rigs to
 * body segments, with anthropometric mass splits (de Leva 1996, male).
 */

export type SegmentId =
  | "pelvis" | "abdomen" | "chest" | "head"
  | "upperArmL" | "foreArmL" | "upperArmR" | "foreArmR"
  | "thighL" | "shinL" | "footL" | "thighR" | "shinR" | "footR";

export interface SegmentSpec {
  id: SegmentId;
  /** Bone that carries this body (body frame = bone world frame at the start). */
  bone: Role;
  /** Bone (or fallback) the capsule reaches toward. */
  end: Role | null;
  parent: SegmentId | null;
  /** Fraction of total mass. */
  mass: number;
  /** Capsule radius as a fraction of character height. */
  radius: number;
  joint: "ball" | "hinge" | "root";
  /** Max swing (degrees) from the start pose for ball joints; max bend for hinges. */
  limitDeg: number;
  /** Hinge only: the bend goes toward the facing direction (elbow) or away from it (knee). */
  bendForward?: boolean;
}

/** Order matters: parents before children. */
export const SEGMENTS: SegmentSpec[] = [
  { id: "pelvis", bone: "hips", end: "spine", parent: null, mass: 0.1117, radius: 0.07, joint: "root", limitDeg: 180 },
  { id: "abdomen", bone: "spine", end: "chest", parent: "pelvis", mass: 0.1633, radius: 0.068, joint: "ball", limitDeg: 35 },
  { id: "chest", bone: "chest", end: "neck", parent: "abdomen", mass: 0.1596, radius: 0.078, joint: "ball", limitDeg: 30 },
  { id: "head", bone: "head", end: null, parent: "chest", mass: 0.0694, radius: 0.058, joint: "ball", limitDeg: 55 },
  { id: "upperArmL", bone: "upperArmL", end: "foreArmL", parent: "chest", mass: 0.0271, radius: 0.028, joint: "ball", limitDeg: 120 },
  { id: "foreArmL", bone: "foreArmL", end: "handL", parent: "upperArmL", mass: 0.0223, radius: 0.023, joint: "hinge", limitDeg: 145, bendForward: true },
  { id: "upperArmR", bone: "upperArmR", end: "foreArmR", parent: "chest", mass: 0.0271, radius: 0.028, joint: "ball", limitDeg: 120 },
  { id: "foreArmR", bone: "foreArmR", end: "handR", parent: "upperArmR", mass: 0.0223, radius: 0.023, joint: "hinge", limitDeg: 145, bendForward: true },
  { id: "thighL", bone: "thighL", end: "shinL", parent: "pelvis", mass: 0.1416, radius: 0.045, joint: "ball", limitDeg: 100 },
  { id: "shinL", bone: "shinL", end: "footL", parent: "thighL", mass: 0.0433, radius: 0.032, joint: "hinge", limitDeg: 150, bendForward: false },
  { id: "footL", bone: "footL", end: "toeL", parent: "shinL", mass: 0.0137, radius: 0.025, joint: "ball", limitDeg: 40 },
  { id: "thighR", bone: "thighR", end: "shinR", parent: "pelvis", mass: 0.1416, radius: 0.045, joint: "ball", limitDeg: 100 },
  { id: "shinR", bone: "shinR", end: "footR", parent: "thighR", mass: 0.0433, radius: 0.032, joint: "hinge", limitDeg: 150, bendForward: false },
  { id: "footR", bone: "footR", end: "toeR", parent: "shinR", mass: 0.0137, radius: 0.025, joint: "ball", limitDeg: 40 },
];


