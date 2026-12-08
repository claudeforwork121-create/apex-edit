/**
 * Humanoid rig detection for ragdolls: maps bone names from Mixamo, Unreal,
 * Unity/VRM humanoid, Blender (Rigify/DEF), 3ds Max Biped and generic rigs to
 * body segments, with anthropometric mass splits (de Leva 1996, male).
 */

export type Role =
  | "hips" | "spine" | "chest" | "neck" | "head"
  | "upperArmL" | "foreArmL" | "handL" | "upperArmR" | "foreArmR" | "handR"
  | "thighL" | "shinL" | "footL" | "toeL" | "thighR" | "shinR" | "footR" | "toeR";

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

/** Lower-case, strip rig prefixes and separators: "mixamorig:LeftArm" → "leftarm", "Bip01 L UpperArm" → "lupperarm". */
export function normBone(name: string): string {
  return name
    .toLowerCase()
    .replace(/^.*[|]/, "")
    .replace(/^(mixamorig\d*[:_]?|bip0*1[ _]?|def[-_]|org[-_]|armature[:_.]|cc_base_|rig[:_])/, "")
    .replace(/[^a-z0-9]/g, "");
}

const SIDE_FORMS: Record<string, string[]> = {
  upperArm: ["{L}arm", "{L}upperarm", "upperarm{l}", "{l}upperarm", "upperarm{L}", "arm{l}"],
  // Joint-named rigs (Halo, BVH): each bone is named after the joint it starts at, so the
  // elbow bone is the forearm, the wrist bone the hand, the knee bone the shin, the ankle the foot.
  foreArm: ["{L}forearm", "{L}lowerarm", "lowerarm{l}", "{l}forearm", "forearm{l}", "forearm{L}", "elbow{l}", "{L}elbow", "{l}elbow", "elbow{L}"],
  hand: ["{L}hand", "hand{l}", "{l}hand", "hand{L}", "wrist{l}", "{L}wrist", "{l}wrist", "wrist{L}"],
  thigh: ["{L}upleg", "{L}upperleg", "thigh{l}", "{l}thigh", "upperleg{l}", "thigh{L}", "upleg{l}", "{L}thigh", "{L}hip", "hip{l}", "hip{L}"],
  // A knee bone, when there is one, is the shin (and "Left_leg" is then the thigh, below).
  shin: ["{L}knee", "knee{L}", "{L}leg", "{L}lowerleg", "calf{l}", "{l}calf", "shin{l}", "lowerleg{l}", "shin{L}", "knee{l}", "{l}knee", "leg{l}", "{L}calf", "{L}shin"],
  foot: ["{L}foot", "foot{l}", "{l}foot", "foot{L}", "ankle{l}", "{L}ankle", "{l}ankle", "ankle{L}"],
  toe: ["{L}toebase", "{L}toes", "{L}toe", "ball{l}", "{l}toe0", "{l}toe", "toe{l}", "toes{l}", "toebase{l}", "{l}toe00"],
};

function sideNames(forms: string[], side: "l" | "r"): string[] {
  const word = side === "l" ? "left" : "right";
  return forms.map((f) => f.replace("{L}", word).replace("{l}", side));
}

const CENTER_FORMS: Record<"hips" | "spine" | "chest" | "neck" | "head", string[]> = {
  hips: ["hips", "pelvis", "hip", "root", "cog"],
  spine: ["spine", "spine01", "spine0", "spine001", "torso", "waist", "lowerback"],
  chest: ["upperchest", "spine2", "spine03", "spine02", "chest", "spine003", "spine002", "spine1", "upperback", "thorax"],
  neck: ["neck", "neck01", "neck1", "neck001"],
  head: ["head", "head01", "headtop"],
};

/**
 * Map rig bone names to ragdoll roles. Returns null if the rig doesn't look
 * like a biped (needs hips, a spine bone, head, both arms and both legs).
 */
export function mapHumanoid(names: readonly string[]): Partial<Record<Role, string>> | null {
  const byNorm = new Map<string, string>();
  for (const n of names) {
    const k = normBone(n);
    if (k && !byNorm.has(k)) byNorm.set(k, n);
  }
  const pick = (cands: string[]): string | undefined => {
    for (const c of cands) { const hit = byNorm.get(c); if (hit) return hit; }
    return undefined;
  };
  const out: Partial<Record<Role, string>> = {};
  for (const k of Object.keys(CENTER_FORMS) as (keyof typeof CENTER_FORMS)[]) {
    const v = pick(CENTER_FORMS[k]);
    if (v) out[k] = v;
  }
  // Chest must differ from spine (some rigs have a single spine bone).
  if (out.chest && out.chest === out.spine) delete out.chest;
  for (const side of ["l", "r"] as const) {
    const S = side === "l" ? "L" : "R";
    for (const [part, forms] of Object.entries(SIDE_FORMS)) {
      const v = pick(sideNames(forms, side));
      if (v) (out as Record<string, string>)[`${part}${S}`] = v;
    }
  }
  // Joint-named legs: with a knee bone as the shin, "Left_leg" is the bone above it (the thigh).
  for (const S of ["L", "R"] as const) {
    const o = out as Record<string, string | undefined>;
    if (o[`shin${S}`] && o[`shin${S}`] === o[`thigh${S}`]) delete o[`thigh${S}`];
    if (!o[`thigh${S}`] && o[`shin${S}`] && /knee/.test(normBone(o[`shin${S}`]!))) {
      const leg = pick(sideNames(["{L}leg", "leg{l}", "{l}leg", "leg{L}"], S === "L" ? "l" : "r"));
      if (leg && leg !== o[`shin${S}`]) o[`thigh${S}`] = leg;
    }
  }
  if (!out.chest && out.spine) out.chest = out.spine;
  const need: Role[] = ["hips", "spine", "head", "upperArmL", "foreArmL", "upperArmR", "foreArmR", "thighL", "shinL", "footL", "thighR", "shinR", "footR"];
  return need.every((r) => out[r]) ? out : null;
}
