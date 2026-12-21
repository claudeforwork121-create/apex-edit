/**
 * "Export for Arma 3": turns saved moves into a local Arma mod folder you can load from the
 * launcher (Mods → Local mod), with no other tools:
 *
 *   @ApexMoves/mod.cpp
 *   @ApexMoves/addons/apex_moves.pbo   (config.cpp + anims/*.rtm)
 *   @ApexMoves/README.txt              (the class names and how to play each one)
 *
 * Each move becomes an upper-body gesture: it plays over whatever the character is doing (standing,
 * crouched, rifle up), the way the game's own hand signals do. In a script:
 *   player playActionNow "apex_<name>";
 */
import type { RigBone, SourceFrame } from "@apex/contract";
import { moveToRtm } from "./rtm";
import { writePbo } from "./pbo";

export const ADDON = "apex_moves";

/** Which arm the gesture frees from the weapon (the other keeps holding it). */
export type GestureHands = "left" | "right" | "both";

export interface ArmaGesture {
  /** Class name suffix: letters, digits and _ (made safe by `armaClassName`). */
  name: string;
  hands: GestureHands;
  move: { name: string; bones: RigBone[]; frames: SourceFrame[]; fps: number; overrides?: Record<string, string> };
}

export const armaClassName = (s: string) => `apex_${(s.trim().replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || "move").slice(0, 40)}`;

/**
 * The game's own blend masks for gestures (VERIFY each against `CfgGesturesMale >> BlendAnims` on
 * the first test night; the test pack lists them). "leftHand"/"rightHand" leave the rest of the body
 * to the base animation; "handsWeapon" takes both arms and the upper body.
 */
const MASK: Record<GestureHands, string> = { left: "leftHand", right: "rightHand", both: "handsWeapon" };
/** Hand IK: 1 = the hand stays on the weapon, 0 = it's free. Pairs of (phase, value). */
const FREE = "{0,1,0.12,0,0.88,0,1,1}";
const HOLD = "{1}";

export function gestureConfig(gestures: readonly { cls: string; file: string; seconds: number; hands: GestureHands }[]): string {
  const lines: string[] = [];
  lines.push(
    "// Written by Apex Edit (Export for Arma 3). Edit the moves in Apex Edit and export again.",
    "class CfgPatches",
    "{",
    `\tclass ${ADDON}`,
    "\t{",
    "\t\tname = \"Apex Edit moves\";",
    "\t\tauthor = \"Apex Edit\";",
    "\t\tunits[] = {};",
    "\t\tweapons[] = {};",
    "\t\trequiredVersion = 2.0;",
    "\t\trequiredAddons[] = {\"A3_Anims_F_Config_Sdr\"};",
    "\t};",
    "};",
    "class CfgMovesBasic",
    "{",
    "\tclass ManActions",
    "\t{",
    ...gestures.map((g) => `\t\t${g.cls} = "";`),
    "\t};",
    "\tclass Actions",
    "\t{",
    "\t\tclass NoActions: ManActions",
    "\t\t{",
    ...gestures.map((g) => `\t\t\t${g.cls}[] = {"${g.cls}", "Gesture"};`),
    "\t\t};",
    "\t};",
    "};",
    "class CfgGesturesMale",
    "{",
    "\tclass Default;",
    "\tclass States",
    "\t{",
  );
  for (const g of gestures) {
    lines.push(
      `\t\tclass ${g.cls}: Default`,
      "\t\t{",
      `\t\t\tfile = "\\${ADDON}\\${g.file}";`,
      `\t\t\tspeed = ${(1 / Math.max(0.1, g.seconds)).toFixed(5)};`,
      "\t\t\tlooped = 0;",
      `\t\t\tmask = "${MASK[g.hands]}";`,
      "\t\t\tinterpolationSpeed = 6;",
      "\t\t\theadBobStrength = 0;",
      "\t\t\theadBobMode = 0;",
      "\t\t\tdisableWeapons = 0;",
      "\t\t\tenableOptics = 1;",
      `\t\t\tleftHandIKCurve[] = ${g.hands === "right" ? HOLD : FREE};`,
      `\t\t\trightHandIKCurve[] = ${g.hands === "left" ? HOLD : FREE};`,
      "\t\t};",
    );
  }
  lines.push("\t};", "};", "");
  return lines.join("\r\n");
}

export interface ArmaModResult { files: { path: string; data: Uint8Array }[]; classes: { cls: string; move: string; seconds: number; hands: GestureHands }[]; warnings: string[] }

/** Builds the mod folder's files (paths relative to the @mod folder). */
export async function buildArmaMod(gestures: readonly ArmaGesture[], modName = "Apex Edit moves"): Promise<ArmaModResult | { error: string }> {
  if (!gestures.length) return { error: "Pick at least one move to export." };
  const enc = new TextEncoder();
  const warnings: string[] = [];
  const used = new Set<string>();
  const out: { cls: string; file: string; seconds: number; hands: GestureHands; data: Uint8Array; move: string }[] = [];
  for (const g of gestures) {
    let cls = armaClassName(g.name); let k = 2;
    while (used.has(cls.toLowerCase())) cls = `${armaClassName(g.name)}_${k++}`;
    used.add(cls.toLowerCase());
    const r = moveToRtm(g.move, { inPlace: true });
    if ("error" in r) return { error: `"${g.move.name}": ${r.error}` };
    warnings.push(...r.warnings.map((w) => `"${g.move.name}": ${w}`));
    out.push({ cls, file: `anims\\${cls.toLowerCase()}.rtm`, seconds: r.seconds, hands: g.hands, data: r.data, move: g.move.name });
  }
  const config = gestureConfig(out);
  const pbo = await writePbo([{ path: "config.cpp", data: enc.encode(config) }, ...out.map((g) => ({ path: g.file, data: g.data }))], { prefix: ADDON, product: "Apex Edit" });
  const readme = [
    `${modName}, exported by Apex Edit on ${new Date().toISOString().slice(0, 10)}.`,
    "",
    "Load it in the Arma 3 Launcher: Mods → ... → Add watched folder (or Local mod) → pick this @ folder.",
    "",
    "Gestures (play over whatever the character is doing):",
    ...out.map((g) => `  ${g.cls.padEnd(36)} ${g.seconds.toFixed(2)} s  ${g.hands === "both" ? "both hands" : `${g.hands} hand`}  (from "${g.move}")`),
    "",
    "In a script or the debug console:",
    `  player playActionNow "${out[0]!.cls}";`,
    "",
  ].join("\r\n");
  const modCpp = [`name = "${modName.replace(/"/g, "'")}";`, `author = "Apex Edit";`, `tooltip = "Gestures recorded and exported with Apex Edit";`, ""].join("\r\n");
  return {
    files: [
      { path: "mod.cpp", data: enc.encode(modCpp) },
      { path: `addons/${ADDON}.pbo`, data: pbo },
      { path: "README.txt", data: enc.encode(readme) },
    ],
    classes: out.map((g) => ({ cls: g.cls, move: g.move, seconds: g.seconds, hands: g.hands })),
    warnings,
  };
}
