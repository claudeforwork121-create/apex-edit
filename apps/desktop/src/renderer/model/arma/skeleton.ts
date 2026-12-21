/**
 * Arma 3's man skeleton (OFP2_ManSkeleton): every character in the game uses it, and an RTM
 * animation drives these bones by name. Names and parents as in the game's model.cfg.
 */

/** [bone, parent] pairs, parents first. */
export const OFP2_MAN_SKELETON: readonly (readonly [string, string])[] = [
  ["Pelvis", ""], ["Spine", "Pelvis"], ["Spine1", "Spine"], ["Spine2", "Spine1"], ["Spine3", "Spine2"],
  ["Camera", "Pelvis"], ["weapon", "Spine1"], ["launcher", "Spine1"],
  ["neck", "Spine3"], ["neck1", "neck"], ["head", "neck1"],
  ["Face_Hub", "head"], ["Face_Jawbone", "Face_Hub"], ["Face_Jowl", "Face_Jawbone"], ["Face_chopRight", "Face_Jawbone"], ["Face_chopLeft", "Face_Jawbone"],
  ["Face_LipLowerMiddle", "Face_Jawbone"], ["Face_LipLowerLeft", "Face_Jawbone"], ["Face_LipLowerRight", "Face_Jawbone"], ["Face_Chin", "Face_Jawbone"], ["Face_Tongue", "Face_Jawbone"],
  ["Face_CornerRight", "Face_Hub"], ["Face_CheekSideRight", "Face_CornerRight"], ["Face_CornerLeft", "Face_Hub"], ["Face_CheekSideLeft", "Face_CornerLeft"],
  ["Face_CheekFrontRight", "Face_Hub"], ["Face_CheekFrontLeft", "Face_Hub"], ["Face_CheekUpperRight", "Face_Hub"], ["Face_CheekUpperLeft", "Face_Hub"],
  ["Face_LipUpperMiddle", "Face_Hub"], ["Face_LipUpperRight", "Face_Hub"], ["Face_LipUpperLeft", "Face_Hub"], ["Face_NostrilRight", "Face_Hub"], ["Face_NostrilLeft", "Face_Hub"],
  ["Face_Forehead", "Face_Hub"], ["Face_BrowFrontRight", "Face_Forehead"], ["Face_BrowFrontLeft", "Face_Forehead"], ["Face_BrowMiddle", "Face_Forehead"],
  ["Face_BrowSideRight", "Face_Forehead"], ["Face_BrowSideLeft", "Face_Forehead"], ["Face_Eyelids", "Face_Hub"],
  ["Face_EyelidUpperRight", "Face_Hub"], ["Face_EyelidUpperLeft", "Face_Hub"], ["Face_EyelidLowerRight", "Face_Hub"], ["Face_EyelidLowerLeft", "Face_Hub"],
  ["EyeLeft", "Face_Hub"], ["EyeRight", "Face_Hub"],
  ...side("Left"), ...side("Right"),
  ...leg("Left"), ...leg("Right"),
];

function side(s: "Left" | "Right"): [string, string][] {
  const h = `${s}Hand`;
  return [
    [`${s}Shoulder`, "Spine3"], [`${s}Arm`, `${s}Shoulder`], [`${s}ArmRoll`, `${s}Arm`], [`${s}ForeArm`, `${s}ArmRoll`], [`${s}ForeArmRoll`, `${s}ForeArm`], [h, `${s}ForeArmRoll`],
    [`${h}Ring`, h], [`${h}Ring1`, `${h}Ring`], [`${h}Ring2`, `${h}Ring1`], [`${h}Ring3`, `${h}Ring2`],
    [`${h}Pinky1`, `${h}Ring`], [`${h}Pinky2`, `${h}Pinky1`], [`${h}Pinky3`, `${h}Pinky2`],
    [`${h}Middle1`, h], [`${h}Middle2`, `${h}Middle1`], [`${h}Middle3`, `${h}Middle2`],
    [`${h}Index1`, h], [`${h}Index2`, `${h}Index1`], [`${h}Index3`, `${h}Index2`],
    [`${h}Thumb1`, h], [`${h}Thumb2`, `${h}Thumb1`], [`${h}Thumb3`, `${h}Thumb2`],
  ];
}
function leg(s: "Left" | "Right"): [string, string][] {
  return [[`${s}UpLeg`, "Pelvis"], [`${s}UpLegRoll`, `${s}UpLeg`], [`${s}Leg`, `${s}UpLegRoll`], [`${s}LegRoll`, `${s}Leg`], [`${s}Foot`, `${s}LegRoll`], [`${s}ToeBase`, `${s}Foot`]];
}

const CANON = new Map(OFP2_MAN_SKELETON.map(([b]) => [b.toLowerCase(), b] as const));

/** A rig bone name without namespaces ("Armature|Pelvis", "rig:Pelvis") and in lower case. */
export const plainBone = (name: string) => name.replace(/^.*[|:]/, "").trim().toLowerCase();

/** The Arma name for a rig bone, or null when the bone isn't part of the man skeleton. */
export const armaBoneName = (name: string): string | null => CANON.get(plainBone(name)) ?? null;
