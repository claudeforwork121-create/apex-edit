import { describe, expect, it } from "vitest";
import { quatFromAxisAngle, type Quat, type RigBone, type SourceFrame, type Vec3 } from "@apex/contract";
import { armaAxes, moveToRtm, readRtm, worldPoses } from "../src/renderer/model/arma/rtm";
import { readPbo, writePbo } from "../src/renderer/model/arma/pbo";
import { armaClassName, buildArmaMod } from "../src/renderer/model/arma/mod";
import { OFP2_MAN_SKELETON, armaBoneName } from "../src/renderer/model/arma/skeleton";
import { applyHandShapes, findHands } from "../src/renderer/model/hand-shapes";

/**
 * A character on Arma's skeleton, in centimetres, standing in a T-pose, facing +Z (so its right
 * side is -X), palms down. Rest rotations are identity; positions are joint heads.
 */
export function armaTestCharacter(prefix = ""): RigBone[] {
  const W: Record<string, Vec3> = {
    Pelvis: [0, 100, 0], Spine: [0, 110, 0], Spine1: [0, 120, 0], Spine2: [0, 130, 0], Spine3: [0, 140, 0], neck: [0, 150, 0], neck1: [0, 155, 0], head: [0, 165, 0],
  };
  for (const [s, x] of [["Left", 1], ["Right", -1]] as const) {
    const H = `${s}Hand`;
    Object.assign(W, {
      [`${s}Shoulder`]: [8 * x, 145, 0], [`${s}Arm`]: [18 * x, 145, 0], [`${s}ArmRoll`]: [25 * x, 145, 0], [`${s}ForeArm`]: [45 * x, 145, 0], [`${s}ForeArmRoll`]: [55 * x, 145, 0], [H]: [70 * x, 145, 0],
      [`${H}Thumb1`]: [73 * x, 144, 4], [`${H}Thumb2`]: [76 * x, 144, 6], [`${H}Thumb3`]: [78 * x, 144, 7],
      [`${H}Index1`]: [78 * x, 145, 3], [`${H}Index2`]: [82 * x, 145, 3], [`${H}Index3`]: [85 * x, 145, 3],
      [`${H}Middle1`]: [79 * x, 145, 1], [`${H}Middle2`]: [83 * x, 145, 1], [`${H}Middle3`]: [86 * x, 145, 1],
      [`${H}Ring`]: [74 * x, 145, -1], [`${H}Ring1`]: [78 * x, 145, -1], [`${H}Ring2`]: [82 * x, 145, -1], [`${H}Ring3`]: [85 * x, 145, -1],
      [`${H}Pinky1`]: [77 * x, 145, -3], [`${H}Pinky2`]: [80 * x, 145, -3], [`${H}Pinky3`]: [82 * x, 145, -3],
      [`${s}UpLeg`]: [10 * x, 95, 0], [`${s}UpLegRoll`]: [10 * x, 85, 0], [`${s}Leg`]: [10 * x, 55, 0], [`${s}LegRoll`]: [10 * x, 45, 0], [`${s}Foot`]: [10 * x, 8, 0], [`${s}ToeBase`]: [10 * x, 2, 12],
    });
  }
  return OFP2_MAN_SKELETON.filter(([b]) => W[b]).map(([b, p]) => {
    const w = W[b]!, pw = p ? W[p]! : ([0, 0, 0] as Vec3);
    return { name: prefix + b, ...(p ? { parent: prefix + p } : {}), pos: [w[0] - pw[0], w[1] - pw[1], w[2] - pw[2]] as Vec3, rot: [0, 0, 0, 1] as Quat };
  });
}

/** Applies a stored RTM matrix (rows X, Y, Z images, then translation; row vectors) to a point. */
const apply = (m: number[], v: Vec3): Vec3 => [0, 1, 2].map((c) => v[0] * m[c]! + v[1] * m[3 + c]! + v[2] * m[6 + c]! + m[9 + c]!) as Vec3;

describe("Arma skeleton", () => {
  it("knows every bone once, parents first", () => {
    const names = OFP2_MAN_SKELETON.map(([b]) => b);
    expect(new Set(names).size).toBe(names.length);
    OFP2_MAN_SKELETON.forEach(([b, p], i) => { if (p) expect(names.indexOf(p)).toBeLessThan(i); else expect(b).toBe("Pelvis"); });
    expect(names).toContain("RightHandThumb3");
    expect(armaBoneName("Armature|leftforearm")).toBe("LeftForeArm");
    expect(armaBoneName("rig:Pelvis")).toBe("Pelvis");
    expect(armaBoneName("mixamorig:Hips")).toBeNull();
  });
});

describe("RTM export", () => {
  const bones = armaTestCharacter("Armature|");
  const still: SourceFrame = { rot: {} };

  it("works out axes and units from the rest pose", () => {
    const ax = armaAxes(bones);
    if ("error" in ax) throw new Error(ax.error);
    expect(ax.metres).toBe(0.01);
    expect(ax.right[0]).toBeCloseTo(-1, 6); // facing +Z, so its right is -X
    expect(ax.up[1]).toBeCloseTo(1, 6);
    expect(ax.forward[2]).toBeCloseTo(1, 6);
    expect(ax.warnings).toEqual([]);
  });

  it("writes identity for every bone at rest", () => {
    const r = moveToRtm({ bones, frames: [still, still, still], fps: 30 });
    if ("error" in r) throw new Error(r.error);
    const f = readRtm(r.data);
    expect(f.bones).toContain("LeftForeArm");
    expect(f.frames.map((x) => x.phase)).toEqual([0, 0.5, 1]);
    for (const fr of f.frames) for (const m of Object.values(fr.m)) m.forEach((v, i) => expect(v).toBeCloseTo([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0][i]!, 5));
  });

  it("turns a forearm about its elbow in Arma's axes", () => {
    // Left forearm 90° about up: the hand swings from out to the left to behind the character.
    const turned: SourceFrame = { rot: { "Armature|LeftForeArm": quatFromAxisAngle([0, 1, 0], 90) } };
    const r = moveToRtm({ bones, frames: [still, turned], fps: 30 });
    if ("error" in r) throw new Error(r.error);
    const m = readRtm(r.data).frames[1]!.m["LeftHand"]!;
    // Arma: X = character's right, Y up, Z forward, metres. Elbow at (-0.45, 1.45, 0), hand at (-0.70, 1.45, 0).
    const hand = apply(m, [-0.7, 1.45, 0]);
    expect(hand[0]).toBeCloseTo(-0.45, 4);
    expect(hand[1]).toBeCloseTo(1.45, 4);
    expect(hand[2]).toBeCloseTo(-0.25, 4);
    const elbow = apply(readRtm(r.data).frames[1]!.m["LeftForeArm"]!, [-0.45, 1.45, 0]);
    expect(elbow.map((v) => +v.toFixed(4) + 0)).toEqual([-0.45, 1.45, 0]);
    // The upper arm didn't move.
    readRtm(r.data).frames[1]!.m["LeftArm"]!.forEach((v, i) => expect(v).toBeCloseTo([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0][i]!, 5));
  });

  it("keeps the character on the spot but reports travel as the motion vector", () => {
    const walk = [0, 1, 2].map((i) => ({ rot: {}, hips: [0, 100, 20 * i] as Vec3 }));
    const inPlace = moveToRtm({ bones, frames: walk, fps: 10 });
    const travel = moveToRtm({ bones, frames: walk, fps: 10 }, { inPlace: false });
    if ("error" in inPlace || "error" in travel) throw new Error("failed");
    const pelvis = readRtm(inPlace.data).frames[2]!.m["Pelvis"]!;
    expect(pelvis.slice(9)).toEqual([0, 0, 0].map((v) => expect.closeTo(v, 5)));
    expect(readRtm(inPlace.data).motion).toEqual([0, 0, 0]);
    expect(readRtm(travel.data).motion[2]).toBeCloseTo(0.4, 5);
    expect(travel.seconds).toBeCloseTo(0.2, 6);
  });

  it("refuses a character that isn't on Arma's skeleton", () => {
    const r = moveToRtm({ bones: [{ name: "Hips" }, { name: "Spine", parent: "Hips", pos: [0, 1, 0] }], frames: [still], fps: 30 });
    expect("error" in r).toBe(true);
  });

  it("writes a single pose as two identical frames", () => {
    const r = moveToRtm({ bones, frames: [still], fps: 30 });
    if ("error" in r) throw new Error(r.error);
    expect(readRtm(r.data).frames.map((f) => f.phase)).toEqual([0, 1]);
  });
});

describe("PBO", () => {
  it("packs files with a prefix and a checksum that reads back", async () => {
    const enc = new TextEncoder();
    const pbo = await writePbo([{ path: "config.cpp", data: enc.encode("class CfgPatches {};") }, { path: "anims/A.rtm", data: new Uint8Array([1, 2, 3]) }], { prefix: "apex_moves" }, 1700000000);
    const back = await readPbo(pbo);
    expect(back.props).toEqual({ prefix: "apex_moves" });
    expect(back.files.map((f) => f.path)).toEqual(["config.cpp", "anims\\a.rtm"]);
    expect(Array.from(back.files[1]!.data)).toEqual([1, 2, 3]);
    pbo[pbo.length - 30] = (pbo[pbo.length - 30]! + 1) & 255;
    await expect(readPbo(pbo)).rejects.toThrow();
  });
});

describe("Arma mod export", () => {
  it("builds a loadable mod folder with one gesture per move", async () => {
    const bones = armaTestCharacter();
    const wave: SourceFrame[] = [0, 1, 2, 3].map((i) => ({ rot: { LeftArm: quatFromAxisAngle([0, 0, 1], 20 * i) } }));
    const r = await buildArmaMod([
      { name: "Halt (freeze)", hands: "left", move: { name: "Halt", bones, frames: wave, fps: 30 } },
      { name: "Halt (freeze)", hands: "both", move: { name: "Halt 2", bones, frames: wave, fps: 30 } },
    ]);
    if ("error" in r) throw new Error(r.error);
    expect(r.files.map((f) => f.path)).toEqual(["mod.cpp", "addons/apex_moves.pbo", "README.txt"]);
    expect(r.classes.map((c) => c.cls)).toEqual(["apex_Halt_freeze", "apex_Halt_freeze_2"]);
    const pbo = await readPbo(r.files[1]!.data);
    expect(pbo.props.prefix).toBe("apex_moves");
    const cfg = new TextDecoder().decode(pbo.files.find((f) => f.path === "config.cpp")!.data);
    expect(cfg).toContain('file = "\\apex_moves\\anims\\apex_halt_freeze.rtm";');
    expect(cfg).toContain('apex_Halt_freeze[] = {"apex_Halt_freeze", "Gesture"};');
    expect(cfg).toContain('mask = "leftHand";');
    expect(cfg.split("{").length).toBe(cfg.split("}").length);
    expect(pbo.files.filter((f) => f.path.endsWith(".rtm"))).toHaveLength(2);
    expect(readRtm(pbo.files.find((f) => f.path.endsWith(".rtm"))!.data).frames).toHaveLength(4);
    expect(armaClassName("  ")).toBe("apex_move");
  });
});

describe("hand shapes", () => {
  const bones = armaTestCharacter();
  const frames: SourceFrame[] = Array.from({ length: 31 }, () => ({ rot: {} }));

  it("finds both hands and their finger joints, knuckle out", () => {
    const h = findHands(bones);
    expect(h.left?.hand).toBe("LeftHand");
    expect(h.left?.fingers.index).toEqual(["LeftHandIndex1", "LeftHandIndex2", "LeftHandIndex3"]);
    expect(h.right?.fingers.pinky).toEqual(["RightHandPinky1", "RightHandPinky2", "RightHandPinky3"]);
    expect(h.left?.fingers.ring).toEqual(["LeftHandRing1", "LeftHandRing2", "LeftHandRing3"]);
  });

  it("curls a fist toward the palm (down, palms-down T-pose) on both sides, only inside the time range", () => {
    const r = applyHandShapes({ bones, frames, fps: 30 }, [{ side: "both", shape: "fist", from: 0.3, to: 0.7 }]);
    expect(r.missing).toEqual([]);
    const tip = (i: number, n: string) => worldPoses(bones, r.frames[i])!.get(n)!.p;
    for (const s of ["Left", "Right"]) {
      const rest = tip(0, `${s}HandIndex3`), mid = tip(15, `${s}HandIndex3`);
      expect(mid[1]).toBeLessThan(rest[1] - 2); // the fingertip goes down toward the palm
      expect(Math.abs(mid[0])).toBeLessThan(Math.abs(rest[0])); // and back toward the hand
    }
    // Outside the range (plus easing) nothing changes.
    expect(r.frames[0]!.rot["LeftHandIndex1"]).toBeUndefined();
    expect(r.frames[30]!.rot["LeftHandIndex1"]).toBeUndefined();
  });

  it("points with the index while the others curl", () => {
    const r = applyHandShapes({ bones, frames, fps: 30 }, [{ side: "right", shape: "point", from: 0, to: 1 }]);
    const w = worldPoses(bones, r.frames[15]);
    expect(w.get("RightHandIndex3")!.p[1]).toBeCloseTo(145, 3);
    expect(w.get("RightHandMiddle3")!.p[1]).toBeLessThan(143);
    expect(r.frames[15]!.rot["LeftHandIndex1"]).toBeUndefined();
  });

  it("reports a hand with no fingers", () => {
    const noFingers = bones.filter((b) => !/Hand.+/.test(b.name));
    const r = applyHandShapes({ bones: noFingers, frames, fps: 30 }, [{ side: "left", shape: "fist", from: 0, to: 1 }]);
    expect(r.missing).toEqual(["left"]);
  });
});
