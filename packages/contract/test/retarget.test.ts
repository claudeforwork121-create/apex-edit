import { describe, expect, it } from "vitest";
import {
  bakeRetarget, checkJointLimit, checkRetarget, eulerFromQuat, mapRig, quatConj, quatFromAxisAngle, quatFromEuler, quatMul, quatNormalize,
  reduceKeys, retargetClip, rotateVec, unwrapEuler,
} from "../src";
import type { Quat, RetargetClip, RigBone, SourceFrame, Vec3 } from "../src";

// ---------------------------------------------------------------- synthetic rigs
type J = { name: string; parent?: string; at: Vec3 };
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dist = (a: Vec3, b: Vec3) => Math.hypot(...sub(a, b));
const dirOf = (a: Vec3, b: Vec3): Vec3 => { const d = sub(b, a); return mul(d, 1 / Math.hypot(...d)); };

interface RigOpts { prefix?: string; aPose?: boolean; scale?: number; legScale?: number; spines?: number; zUp?: boolean; vrm?: boolean; restTwist?: boolean; noToes?: boolean }

/** World joint positions of a humanoid (Y up, facing +Z, left = +X), metres. */
function joints(o: RigOpts): J[] {
  const s = o.scale ?? 1, ls = o.legScale ?? 1;
  const hipY = 0.95 * ls;
  const J: J[] = [{ name: "Hips", at: [0, hipY, 0] }];
  const n = o.spines ?? 3; let prev = "Hips"; let y = hipY;
  const names = n === 1 ? ["Spine"] : n === 2 ? ["Spine", "Spine1"] : Array.from({ length: n }, (_v, i) => (i ? `Spine${i}` : "Spine"));
  for (const nm of names) { y += 0.45 / n; J.push({ name: nm, parent: prev, at: [0, y, 0.01] }); prev = nm; }
  const chest = prev;
  J.push({ name: "Neck", parent: chest, at: [0, y + 0.1, 0.01] }, { name: "Head", parent: "Neck", at: [0, y + 0.2, 0.02] }, { name: "HeadTop_End", parent: "Head", at: [0, y + 0.4, 0.02] });
  for (const [S, x] of [["Left", 1], ["Right", -1]] as const) {
    const sh: Vec3 = [0.05 * x, y - 0.02, 0]; const ua: Vec3 = [0.17 * x, y - 0.04, 0];
    const dir: Vec3 = o.aPose ? [Math.SQRT1_2 * x, -Math.SQRT1_2, 0] : [x, 0, 0];
    const fa = add(ua, mul(dir, 0.28)), ha = add(fa, mul(dir, 0.26)), fi = add(ha, mul(dir, 0.08)), ft = add(fi, mul(dir, 0.04));
    J.push({ name: `${S}Shoulder`, parent: chest, at: sh }, { name: `${S}Arm`, parent: `${S}Shoulder`, at: ua }, { name: `${S}ForeArm`, parent: `${S}Arm`, at: fa }, { name: `${S}Hand`, parent: `${S}ForeArm`, at: ha },
      { name: `${S}HandIndex1`, parent: `${S}Hand`, at: fi }, { name: `${S}HandIndex2`, parent: `${S}HandIndex1`, at: ft }, { name: `${S}HandIndex3`, parent: `${S}HandIndex2`, at: add(ft, mul(dir, 0.03)) }, { name: `${S}HandIndex4`, parent: `${S}HandIndex3`, at: add(ft, mul(dir, 0.05)) });
    const th: Vec3 = [0.09 * x, hipY - 0.05 * ls, 0]; const kn: Vec3 = [0.1 * x, hipY - 0.48 * ls, 0.01]; const an: Vec3 = [0.1 * x, 0.08, 0]; const toe: Vec3 = [0.1 * x, 0.02, 0.13];
    J.push({ name: `${S}UpLeg`, parent: "Hips", at: th }, { name: `${S}Leg`, parent: `${S}UpLeg`, at: kn }, { name: `${S}Foot`, parent: `${S}Leg`, at: an });
    if (!o.noToes) J.push({ name: `${S}ToeBase`, parent: `${S}Foot`, at: toe }, { name: `${S}Toe_End`, parent: `${S}ToeBase`, at: add(toe, [0, 0, 0.06]) });
  }
  return J.map((j) => ({ ...j, at: mul(j.at, s) }));
}

const VRM: Record<string, string> = { Hips: "J_Bip_C_Hips", Spine: "J_Bip_C_Spine", Spine1: "J_Bip_C_Chest", Spine2: "J_Bip_C_UpperChest", Neck: "J_Bip_C_Neck", Head: "J_Bip_C_Head" };
const vrmName = (n: string) => VRM[n] ?? n.replace(/^(Left|Right)(.*)$/, (_m, s: string, r: string) => `J_Bip_${s[0]}_${({ UpLeg: "UpperLeg", Leg: "LowerLeg", Arm: "UpperArm", ForeArm: "LowerArm", HandIndex1: "Index1", HandIndex2: "Index2", HandIndex3: "Index3", HandIndex4: "Index3_end" } as Record<string, string>)[r] ?? r}`);

/** Rest bones (local pos/rot) for joints, with optional non-identity rest rotations and a Z-up root. */
function rig(o: RigOpts = {}): RigBone[] {
  const js = joints(o);
  const byName = new Map(js.map((j) => [j.name, j] as const));
  const W = new Map<string, Quat>();
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const rootQ: Quat = o.zUp ? quatFromAxisAngle([1, 0, 0], 90) : [0, 0, 0, 1]; // Y-up body inside a Z-up skeleton space
  const out: RigBone[] = [];
  for (const j of js) {
    const w: Quat = o.restTwist ? quatNormalize(quatMul(rootQ, quatFromAxisAngle([rnd(), rnd(), rnd()], 70 * rnd()))) : rootQ;
    W.set(j.name, w);
    const pw = j.parent ? W.get(j.parent)! : ([0, 0, 0, 1] as Quat);
    const at = rotateVec(rootQ, j.at); const pat = j.parent ? rotateVec(rootQ, byName.get(j.parent)!.at) : ([0, 0, 0] as Vec3);
    const pos = rotateVec(quatConj(pw), sub(at, pat));
    const rot = quatMul(quatConj(pw), w);
    const name = o.vrm ? vrmName(j.name) : (o.prefix ?? "") + j.name;
    out.push({ name, parent: j.parent ? (o.vrm ? vrmName(j.parent) : (o.prefix ?? "") + j.parent) : undefined, pos, rot });
  }
  return out;
}

/** World positions of a rig's joints for given local rotations (rest where missing). */
function fkPositions(bones: RigBone[], f: SourceFrame): Map<string, Vec3> {
  const W = new Map<string, Quat>(), P = new Map<string, Vec3>();
  for (const b of bones) {
    const pw = b.parent ? W.get(b.parent)! : ([0, 0, 0, 1] as Quat); const pp = b.parent ? P.get(b.parent)! : ([0, 0, 0] as Vec3);
    W.set(b.name, quatMul(pw, f.rot[b.name] ?? b.rot!));
    const lp = !b.parent && f.hips ? f.hips : b.pos!;
    P.set(b.name, add(pp, rotateVec(pw, lp)));
  }
  return P;
}
const clipJoint = (c: RetargetClip, t: number, name: string) => c.joints[t]![c.bones.indexOf(name)]!;

/** A source frame that turns some bones (world-space turns about axes, applied as local offsets). */
function posed(bones: RigBone[], turns: Record<string, [Vec3, number]>, hips?: Vec3): SourceFrame {
  const rot: Record<string, Quat> = {};
  for (const b of bones) { const t = turns[b.name]; if (t) rot[b.name] = quatMul(b.rot!, quatFromAxisAngle(t[0], t[1])); }
  return { rot, hips };
}
const ok = (r: ReturnType<typeof retargetClip>): RetargetClip => { if ("error" in r) throw new Error(r.error); return r; };

// ---------------------------------------------------------------- tests
describe("mapRig", () => {
  it("maps Mixamo names, shoulders, fingers and the spine chain", () => {
    const m = mapRig(rig({ prefix: "mixamorig:" }));
    expect(m.missing).toEqual([]);
    expect(m.roles.upperArmL).toBe("mixamorig:LeftArm");
    expect(m.roles.shoulderL).toBe("mixamorig:LeftShoulder");
    expect(m.roles.index1L).toBe("mixamorig:LeftHandIndex1");
    expect(m.roles.index3L).toBe("mixamorig:LeftHandIndex3");
    expect(m.spine).toEqual(["mixamorig:Spine", "mixamorig:Spine1", "mixamorig:Spine2"]);
    expect(m.neck).toEqual(["mixamorig:Neck"]);
  });
  it("maps VRM (VRoid) names", () => {
    const m = mapRig(rig({ vrm: true }));
    expect(m.missing).toEqual([]);
    expect(m.roles.thighL).toBe("J_Bip_L_UpperLeg");
    expect(m.roles.foreArmR).toBe("J_Bip_R_LowerArm");
    expect(m.roles.index1R).toBe("J_Bip_R_Index1");
  });
  it("maps joint-named Maya rigs with control bones in between", () => {
    const bones: RigBone[] = [
      { name: "Location_CTRL_74" }, { name: "Hips_Jnt_73", parent: "Location_CTRL_74", pos: [0, 1, 0] }, { name: "Hips_rot_CTRL_21", parent: "Hips_Jnt_73" },
      { name: "LowerSpine_Jnt_71", parent: "Hips_Jnt_73", pos: [0, 0.2, 0] }, { name: "UpperSpine_Jnt_70", parent: "LowerSpine_Jnt_71", pos: [0, 0.2, 0] },
      { name: "Neck_Jnt_23", parent: "UpperSpine_Jnt_70", pos: [0, 0.2, 0] }, { name: "Head_Jnt_22", parent: "Neck_Jnt_23", pos: [0, 0.1, 0] },
    ];
    for (const [S, x, k] of [["L", 1, 1], ["R", -1, 2]] as const) bones.push(
      { name: `${S}_Shoulder_Jnt_4${k}`, parent: "UpperSpine_Jnt_70", pos: [0.05 * x, 0.15, 0] }, { name: `${S}_UpperArm_Jnt_5${k}`, parent: `${S}_Shoulder_Jnt_4${k}`, pos: [0.1 * x, 0, 0] },
      { name: `${S}_LowerArmIK_Jnt_6${k}`, parent: `${S}_UpperArm_Jnt_5${k}`, pos: [0.3 * x, 0, 0] }, { name: `${S}_Hand_Jnt_7${k}`, parent: `${S}_LowerArmIK_Jnt_6${k}`, pos: [0.25 * x, 0, 0] },
      { name: `${S}_Thigh_Jnt_8${k}`, parent: "Hips_rot_CTRL_21", pos: [0.1 * x, 0, 0] }, { name: `${S}_Shin_Jnt_9${k}`, parent: `${S}_Thigh_Jnt_8${k}`, pos: [0, -0.45, 0] },
      { name: `${S}_Foot_Jnt_1${k}`, parent: `${S}_Shin_Jnt_9${k}`, pos: [0, -0.45, 0] },
    );
    const m = mapRig(bones);
    expect(m.missing).toEqual([]);
    expect(m.roles.foreArmL).toBe("L_LowerArmIK_Jnt_61");
    expect(m.roles.shoulderR).toBe("R_Shoulder_Jnt_42");
  });
  it("names the missing bones of a rig it can't use", () => {
    const bones = rig().filter((b) => !/^Left(Arm|ForeArm|Hand)/.test(b.name));
    const r = retargetClip({ bones: rig(), frames: [{ rot: {} }] }, { bones }, { fps: 30 });
    expect("error" in r && r.missing).toEqual(["upperArmL", "foreArmL", "handL"]);
    expect("error" in r && r.error).toContain("left upper arm");
  });
  it("lets the mapping table override and unmap bones", () => {
    const m = mapRig(rig(), { jaw: "Head", toeL: null });
    expect(m.roles.jaw).toBe("Head");
    expect(m.roles.toeL).toBeUndefined();
  });
});

describe("retargetClip", () => {
  const pose = (bones: RigBone[], p = "") => posed(bones, {
    [`${p}LeftArm`]: [[0, 0, 1], -60], [`${p}LeftForeArm`]: [[0, 1, 0], 70], [`${p}RightArm`]: [[1, 0, 0], 40],
    [`${p}LeftUpLeg`]: [[1, 0, 0], -50], [`${p}LeftLeg`]: [[1, 0, 0], 60], [`${p}Spine1`]: [[0, 1, 0], 20], [`${p}Head`]: [[1, 0, 0], 15],
  });
  const off = { fps: 30, contacts: false, limits: false, faceForward: false } as const;

  it("copies a rig onto itself exactly", () => {
    const b = rig({ restTwist: true });
    const f = posed(b, { LeftArm: [[0, 0, 1], -60], LeftForeArm: [[0, 1, 0], 70], RightArm: [[1, 0, 0], 40], LeftUpLeg: [[1, 0, 0], -50], LeftLeg: [[1, 0, 0], 60], LeftHandIndex1: [[0, 0, 1], 30] });
    const c = ok(retargetClip({ bones: b, frames: [f] }, { bones: b }, off));
    const want = fkPositions(b, f);
    for (const n of ["LeftHand", "RightHand", "LeftFoot", "Head", "LeftHandIndex3", "LeftToeBase"]) expect(dist(clipJoint(c, 0, n), want.get(n)!)).toBeLessThan(1e-6);
  });

  it("copies limb directions between a T-pose and an A-pose rig with other proportions and rest rotations", () => {
    const src = rig({ prefix: "mixamorig:" }); const tgt = rig({ aPose: true, restTwist: true, scale: 1.2, legScale: 1.1 });
    const f = pose(src, "mixamorig:");
    const c = ok(retargetClip({ bones: src, frames: [f] }, { bones: tgt }, off));
    const sp = fkPositions(src, f);
    for (const [a, b] of [["LeftArm", "LeftForeArm"], ["LeftForeArm", "LeftHand"], ["RightArm", "RightForeArm"], ["LeftUpLeg", "LeftLeg"], ["LeftLeg", "LeftFoot"], ["Head", "HeadTop_End"]] as const) {
      const ds = dirOf(sp.get(`mixamorig:${a}`)!, sp.get(`mixamorig:${b}`)!); const dt = dirOf(clipJoint(c, 0, a), clipJoint(c, 0, b));
      expect(Math.hypot(...sub(ds, dt))).toBeLessThan(0.02);
    }
    // Rest source (T-pose) puts the A-pose target's arms out sideways.
    const r = ok(retargetClip({ bones: src, frames: [{ rot: {} }] }, { bones: tgt }, off));
    expect(dirOf(clipJoint(r, 0, "LeftArm"), clipJoint(r, 0, "LeftForeArm"))[1]).toBeCloseTo(0, 5);
  });

  it("spreads the bend over a different number of spine bones and handles a Z-up skeleton", () => {
    const src = rig({ spines: 1 }); const tgt = rig({ spines: 4, zUp: true });
    const f = posed(src, { Spine: [[1, 0, 0], 30], Head: [[0, 1, 0], 25] });
    const c = ok(retargetClip({ bones: src, frames: [f] }, { bones: tgt }, off));
    const sp = fkPositions(src, f);
    // Neck→head direction (in body space; target body is the source's turned 90° about X).
    const toBody = quatFromAxisAngle([1, 0, 0], -90);
    const dt = rotateVec(toBody, dirOf(clipJoint(c, 0, "Head"), clipJoint(c, 0, "HeadTop_End")));
    const ds = dirOf(sp.get("Head")!, sp.get("HeadTop_End")!);
    expect(Math.hypot(...sub(ds, dt))).toBeLessThan(0.02);
    // Each target spine bone carries part of the bend.
    const b = c.bones; const spineTurns = ["Spine", "Spine1", "Spine2", "Spine3"].map((n) => { const i = b.indexOf(n); const r0 = tgt[i]!.rot!; const q = quatMul(quatConj(r0), c.rot[0]![i]!); return 2 * Math.acos(Math.min(1, Math.abs(q[3]))) * 57.3; });
    for (const a of spineTurns) { expect(a).toBeGreaterThan(3); expect(a).toBeLessThan(15); }
  });

  it("scales root motion by leg length and can keep the character in place", () => {
    const src = rig(); const tgt = rig({ scale: 100, legScale: 1 }); // centimetre rig
    const frames: SourceFrame[] = Array.from({ length: 31 }, (_v, t) => ({ rot: {}, hips: [0, 0.95, t * 0.05] as Vec3 }));
    const c = ok(retargetClip({ bones: src, frames }, { bones: tgt }, { ...off, contacts: false }));
    expect(clipJoint(c, 30, "Hips")[2] - clipJoint(c, 0, "Hips")[2]).toBeCloseTo(150, 3);
    expect(clipJoint(c, 30, "Hips")[1]).toBeCloseTo(95, 3);
    const p = ok(retargetClip({ bones: src, frames }, { bones: tgt }, { ...off, inPlace: true }));
    expect(Math.abs(clipJoint(p, 15, "Hips")[2])).toBeLessThan(1e-6);
  });

  it("faces the clip forward", () => {
    const src = rig(); const tgt = rig();
    const f = posed(src, { Hips: [[0, 1, 0], 90] });
    const c = ok(retargetClip({ bones: src, frames: [f] }, { bones: tgt }, { fps: 30, contacts: false }));
    const l = sub(clipJoint(c, 0, "LeftUpLeg"), clipJoint(c, 0, "RightUpLeg"));
    expect(l[0]).toBeGreaterThan(0.17); expect(Math.abs(l[2])).toBeLessThan(1e-6);
  });

  it("keeps the target inside its joint limits", () => {
    const src = rig(); const tgt = rig({ restTwist: true });
    const f = posed(src, { LeftLeg: [[1, 0, 0], -80], LeftForeArm: [[0, 1, 0], -90] }); // knee and elbow bent the wrong way
    const c = ok(retargetClip({ bones: src, frames: [f] }, { bones: tgt }, { fps: 30, contacts: false }));
    const body = { left: [1, 0, 0] as Vec3, up: [0, 1, 0] as Vec3, fwd: [0, 0, 1] as Vec3 };
    const restW = new Map<string, Quat>(); for (const b of tgt) restW.set(b.name, b.parent ? quatMul(restW.get(b.parent)!, b.rot!) : b.rot!);
    for (const n of ["LeftLeg", "LeftForeArm"]) {
      const i = tgt.findIndex((b) => b.name === n); const b = tgt[i]!; const child = tgt.find((k) => k.parent === n)!;
      const d = mul(child.pos!, 1 / Math.hypot(...child.pos!));
      expect(checkJointLimit(n, c.rot[0]![i]!, b.rot!, d, restW.get(b.parent!)!, body, 0, mul(b.pos!, 1 / Math.hypot(...b.pos!))).over).toBeLessThan(0.01);
    }
  });

  it("pins planted feet and settles the hips when the target's legs are shorter", () => {
    const src = rig(); const tgt = rig({ legScale: 0.8, aPose: true });
    // The source sways side to side and bobs while both feet stay put (legs follow by IK in a real clip; here they
    // stay straight, so its feet slide a little; the target must not).
    const frames: SourceFrame[] = Array.from({ length: 40 }, (_v, t) => ({ rot: {}, hips: [0.01 * Math.sin(t / 6), 0.95 - 0.01 * (1 - Math.cos(t / 6)), 0] as Vec3 }));
    const c = ok(retargetClip({ bones: src, frames }, { bones: tgt }, { fps: 30, faceForward: false }));
    const feet = c.contacts.filter((k) => k.kind === "foot");
    expect(feet.length).toBe(2);
    for (const k of feet) {
      const n = k.side === "L" ? "LeftFoot" : "RightFoot";
      const p0 = clipJoint(c, k.start, n);
      for (let t = k.start; t <= k.end; t++) expect(dist(clipJoint(c, t, n), p0)).toBeLessThan(1e-4);
    }
    // Never under the floor.
    for (let t = 0; t < 40; t++) for (const n of ["LeftToeBase", "RightToeBase", "LeftFoot"]) expect(clipJoint(c, t, n)[1]).toBeGreaterThan(c.ground - 1e-6);
  });

  it("lets a joint go as far past the table as the recording does, and no further", () => {
    const src = rig(); const tgt = rig({ scale: 1.1 });
    // Arm swung 75° back: 25° past the table's 50°, which a real performer can do.
    const f = posed(src, { LeftArm: [[0, 1, 0], 75] });
    const sp = fkPositions(src, f);
    const c = ok(retargetClip({ bones: src, frames: [f] }, { bones: tgt }, { fps: 30, contacts: false, faceForward: false }));
    const want = dirOf(sp.get("LeftArm")!, sp.get("LeftForeArm")!), got = dirOf(clipJoint(c, 0, "LeftArm"), clipJoint(c, 0, "LeftForeArm"));
    expect(dist(want, got)).toBeLessThan(0.01);
    const base = ok(retargetClip({ bones: src, frames: [f] }, { bones: tgt }, { fps: 30, contacts: false, faceForward: false, limits: false, clearance: false }));
    expect(checkRetarget({ bones: tgt }, c).limit.over).toBeGreaterThan(20);
    expect(checkRetarget({ bones: tgt }, c, { baseline: base }).limit.over).toBeLessThan(0.01);
  });

  it("keeps the arms out of a wider torso", () => {
    const src = rig(); const tgt = rig();
    const f = posed(src, { LeftArm: [[0, 0, 1], -80], RightArm: [[0, 0, 1], 80] }); // arms down at the sides
    const frames = Array.from({ length: 5 }, () => f);
    const torsoRadius = 0.25;
    const off = ok(retargetClip({ bones: src, frames }, { bones: tgt }, { fps: 30, faceForward: false, torsoRadius, clearance: false }));
    expect(Math.max(...checkRetarget({ bones: tgt }, off, { torsoRadius }).inside)).toBeGreaterThan(0.05);
    const c = ok(retargetClip({ bones: src, frames }, { bones: tgt }, { fps: 30, faceForward: false, torsoRadius }));
    expect(Math.max(...checkRetarget({ bones: tgt }, c, { torsoRadius }).inside)).toBeLessThan(0.01);
  });

  it("reports slide, contacts and limits for a pinned clip", () => {
    const src = rig(); const tgt = rig({ legScale: 0.8, aPose: true });
    const frames: SourceFrame[] = Array.from({ length: 40 }, (_v, t) => ({ rot: {}, hips: [0.01 * Math.sin(t / 6), 0.95 - 0.01 * (1 - Math.cos(t / 6)), 0] as Vec3 }));
    const c = ok(retargetClip({ bones: src, frames }, { bones: tgt }, { fps: 30, faceForward: false }));
    const k = checkRetarget({ bones: tgt }, c);
    expect(k.footSlide.max).toBeLessThan(1e-3); expect(k.contact.max).toBeLessThan(1e-3); expect(k.limit.over).toBeLessThan(0.01);
    expect(k.inside.length).toBe(40);
  });

  it("keeps clapping hands together on a wider target", () => {
    const src = rig(); const tgt = rig({ scale: 1.3 });
    // Arms swung forward so the hands meet in front of the chest.
    const clap = posed(src, { LeftArm: [[0, 1, 0], -105], RightArm: [[0, 1, 0], 105] });
    const frames = Array.from({ length: 10 }, () => clap);
    const sp = fkPositions(src, clap);
    expect(dist(sp.get("LeftHand")!, sp.get("RightHand")!)).toBeLessThan(0.12);
    const c = ok(retargetClip({ bones: src, frames }, { bones: tgt }, { fps: 30, faceForward: false }));
    expect(c.contacts.some((k) => k.kind === "hands")).toBe(true);
    const want = dist(sp.get("LeftHand")!, sp.get("RightHand")!) * 1.3;
    for (let t = 0; t < 10; t++) expect(Math.abs(dist(clipJoint(c, t, "LeftHand"), clipJoint(c, t, "RightHand")) - want)).toBeLessThan(0.02);
  });
});

describe("smoothness", () => {
  it("doesn't jolt an arm where a resting hand's pin starts and ends", () => {
    const src = rig(); const tgt = rig({ aPose: true, restTwist: true, scale: 1.2 });
    // The left arm lowers with a bent elbow, rests, then lifts again (30 fps).
    const ease = (x: number) => x * x * (3 - 2 * x);
    const frames = Array.from({ length: 70 }, (_v, t) => {
      const k = t < 20 ? ease(t / 20) : t < 45 ? 1 : 1 - ease(Math.min(1, (t - 45) / 20));
      return posed(src, { LeftArm: [[0, 0, 1], -70 * k], LeftForeArm: [[0, 0.6, 0.8], -20 - 50 * k] });
    });
    const c = ok(retargetClip({ bones: src, frames }, { bones: tgt }, { fps: 30, faceForward: false }));
    expect(c.contacts.some((k) => k.kind === "hand" && k.side === "L")).toBe(true);
    const ang = (q: Quat, r: Quat) => (2 * Math.acos(Math.min(1, Math.abs(q[0] * r[0] + q[1] * r[1] + q[2] * r[2] + q[3] * r[3]))) * 180) / Math.PI;
    const mid = (a: Quat, b: Quat): Quat => { const sg = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? -1 : 1; return quatNormalize([a[0] + sg * b[0], a[1] + sg * b[1], a[2] + sg * b[2], a[3] + sg * b[3]]); };
    for (const bone of ["LeftArm", "LeftForeArm", "LeftHand"]) {
      const i = c.bones.indexOf(bone); let worst = 0;
      for (let t = 1; t < 69; t++) worst = Math.max(worst, ang(c.rot[t]![i]!, mid(c.rot[t - 1]![i]!, c.rot[t + 1]![i]!)));
      expect(worst, bone).toBeLessThan(4); // was 16° on the upper arm before pins eased in
    }
  });
});

describe("keys", () => {
  it("unwraps Euler angles to the nearest equivalent", () => {
    expect(unwrapEuler([-179, 0, 0], [179, 0, 0])).toEqual([181, 0, 0]);
    const e = unwrapEuler(eulerFromQuat(quatFromEuler([170, 80, 10])), [190, 100, 190]);
    const q1 = quatFromEuler(e), q2 = quatFromEuler([170, 80, 10]);
    expect(Math.abs(q1[0] * q2[0] + q1[1] * q2[1] + q1[2] * q2[2] + q1[3] * q2[3])).toBeCloseTo(1, 6);
  });
  it("thins keys within tolerance", () => {
    const line = Array.from({ length: 50 }, (_v, i) => [i, 2 * i, 0] as Vec3);
    expect(reduceKeys(line, 0.01)).toEqual([0, 49]);
    const wave = Array.from({ length: 100 }, (_v, i) => [Math.sin(i / 10) * 30, 0, 0] as Vec3);
    const keep = reduceKeys(wave, 0.5);
    expect(keep.length).toBeLessThan(40);
  });
  it("bakes editable keys that play back the retargeted pose", () => {
    const src = rig(); const tgt = rig({ aPose: true });
    const frames = Array.from({ length: 30 }, (_v, t) => posed(src, { LeftArm: [[0, 0, 1], -2 * t], Hips: [[0, 1, 0], t] }, [0, 0.95, t * 0.01]));
    const c = ok(retargetClip({ bones: src, frames }, { bones: tgt }, { fps: 30, faceForward: false, contacts: false }));
    let id = 0;
    const keys = bakeRetarget(tgt, c, { fps: 30, start: 1000, newId: () => `k${id++}` });
    const arm = keys.LeftArm!.rotation;
    expect(arm[0]!.t).toBe(1000);
    expect(arm.length).toBeLessThan(30);
    expect(keys.Hips!.position!.length).toBeGreaterThanOrEqual(2);
    // The last key reproduces the last frame's local rotation: rest · euler(offset).
    const i = c.bones.indexOf("LeftArm");
    const q = quatMul(tgt[i]!.rot!, quatFromEuler(arm[arm.length - 1]!.v));
    const w = c.rot[29]![i]!;
    expect(Math.abs(q[0] * w[0] + q[1] * w[1] + q[2] * w[2] + q[3] * w[3])).toBeCloseTo(1, 5);
  });
});
