/** Humanoid bone-name mapping (Mixamo, Unreal, VRM, Blender, Biped, joint-named Halo/BVH rigs), shared by ragdolls and posing. */
export type Role =
  | "hips" | "spine" | "chest" | "neck" | "head"
  | "upperArmL" | "foreArmL" | "handL" | "upperArmR" | "foreArmR" | "handR"
  | "thighL" | "shinL" | "footL" | "toeL" | "thighR" | "shinR" | "footR" | "toeR";

/** Lower-case, strip rig prefixes and separators: "mixamorig:LeftArm" → "leftarm", "Bip01 L UpperArm" → "lupperarm". */
export function normBone(name: string): string {
  return name
    .toLowerCase()
    .replace(/^.*[|]/, "")
    .replace(/^(mixamorig\d*[:_]?|bip0*1[ _]?|def[-_]|org[-_]|armature[:_.]|cc_base_|rig[:_])/, "")
    // Sketchfab/Maya exports: "L_Thigh_Jnt_16" → "L_Thigh" (joint tag and node-number suffix).
    .replace(/[-_ ]?(jnt|joint|bind|bn)([-_ ]?\d+)?$/, "")
    .replace(/[^a-z0-9]/g, "");
}

const SIDE_FORMS: Record<string, string[]> = {
  upperArm: ["{L}arm", "{L}upperarm", "upperarm{l}", "{l}upperarm", "upperarm{L}", "arm{l}"],
  // Joint-named rigs (Halo, BVH): each bone is named after the joint it starts at, so the
  // elbow bone is the forearm, the wrist bone the hand, the knee bone the shin, the ankle the foot.
  foreArm: ["{L}forearm", "{L}lowerarm", "{l}lowerarmik", "{l}lowerarm", "lowerarm{l}", "{l}forearm", "forearm{l}", "forearm{L}", "elbow{l}", "{L}elbow", "{l}elbow", "elbow{L}"],
  hand: ["{L}hand", "hand{l}", "{l}hand", "hand{L}", "wrist{l}", "{L}wrist", "{l}wrist", "wrist{L}"],
  thigh: ["{L}upleg", "{L}upperleg", "thigh{l}", "{l}thigh", "upperleg{l}", "thigh{L}", "upleg{l}", "{L}thigh", "{L}hip", "hip{l}", "hip{L}"],
  // A knee bone, when there is one, is the shin (and "Left_leg" is then the thigh, below).
  shin: ["{L}knee", "knee{L}", "{L}leg", "{L}lowerleg", "calf{l}", "{l}calf", "shin{l}", "lowerleg{l}", "shin{L}", "knee{l}", "{l}knee", "leg{l}", "{L}calf", "{L}shin", "{l}shin"],
  foot: ["{L}foot", "foot{l}", "{l}foot", "foot{L}", "ankle{l}", "{L}ankle", "{l}ankle", "ankle{L}"],
  toe: ["{L}toebase", "{L}toes", "{L}toe", "ball{l}", "{l}toe0", "{l}toe", "toe{l}", "toes{l}", "toebase{l}", "{l}toe00", "{l}toes"],
};

function sideNames(forms: string[], side: "l" | "r"): string[] {
  const word = side === "l" ? "left" : "right";
  return forms.map((f) => f.replace("{L}", word).replace("{l}", side));
}

const CENTER_FORMS: Record<"hips" | "spine" | "chest" | "neck" | "head", string[]> = {
  hips: ["hips", "pelvis", "hip", "root", "cog"],
  spine: ["spine", "spine01", "spine0", "spine001", "torso", "waist", "lowerback", "lowerspine"],
  chest: ["upperchest", "spine2", "spine03", "spine02", "chest", "spine003", "spine002", "spine1", "upperback", "thorax", "upperspine"],
  neck: ["neck", "neck01", "neck1", "neck001"],
  head: ["head", "head01", "headtop"],
};

/**
 * Map rig bone names to ragdoll roles. Returns null if the rig doesn't look
 * like a biped (needs hips, a spine bone, head, both arms and both legs).
 */
export function mapHumanoid(names: readonly string[]): Partial<Record<Role, string>> | null {
  const out = mapHumanoidPartial(names);
  return HUMANOID_REQUIRED.every((r) => out[r]) ? out : null;
}

/** Roles a rig needs to count as a biped (hands are optional here; retargeting also needs them). */
export const HUMANOID_REQUIRED: readonly Role[] = ["hips", "spine", "head", "upperArmL", "foreArmL", "upperArmR", "foreArmR", "thighL", "shinL", "footL", "thighR", "shinR", "footR"];

/** Like `mapHumanoid`, but returns whatever roles it found even when the rig isn't a full biped. */
export function mapHumanoidPartial(names: readonly string[]): Partial<Record<Role, string>> {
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
  return out;
}
