import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { beginDrag, dragJoint, fabrik, isPinned } from "../src/scene/ik";
import { JointLimits, limitFor } from "../src/scene/joint-limits";

/** Hips with a spine/arm chain and two legs (metres, Y up). */
function rig() {
  const mk = (name: string, parent: THREE.Object3D | null, p: [number, number, number]) => { const b = new THREE.Bone(); b.name = name; b.position.set(...p); parent?.add(b); return b; };
  const root = new THREE.Group();
  const hips = mk("Hips", root, [0, 1, 0]); const spine = mk("Spine", hips, [0, 0.15, 0]); const chest = mk("Spine2", spine, [0, 0.25, 0]);
  const neck = mk("Neck", chest, [0, 0.15, 0]); mk("Head", neck, [0, 0.1, 0]);
  const sh = mk("RightShoulder", chest, [-0.08, 0.12, 0]); const arm = mk("RightArm", sh, [-0.1, 0, 0]); const fore = mk("RightForeArm", arm, [-0.28, 0, 0]); const hand = mk("RightHand", fore, [-0.26, 0, 0]); mk("RightHandMiddle1", hand, [-0.08, 0, 0]);
  const lsh = mk("LeftShoulder", chest, [0.08, 0.12, 0]); mk("LeftArm", lsh, [0.1, 0, 0]);
  for (const [s, x] of [["Left", 0.1], ["Right", -0.1]] as const) { const up = mk(`${s}UpLeg`, hips, [x, -0.05, 0]); const leg = mk(`${s}Leg`, up, [0, -0.45, 0]); const foot = mk(`${s}Foot`, leg, [0, -0.43, 0]); mk(`${s}ToeBase`, foot, [0, -0.05, 0.12]); }
  root.updateMatrixWorld(true);
  const all: THREE.Bone[] = []; root.traverse((o) => { if ((o as THREE.Bone).isBone) all.push(o as THREE.Bone); });
  const by = (n: string) => all.find((b) => b.name === n)!;
  const wp = (o: THREE.Object3D) => { o.updateMatrixWorld(true); return o.getWorldPosition(new THREE.Vector3()); };
  const lengths = () => all.filter((b) => (b.parent as THREE.Bone).isBone).map((b) => wp(b).distanceTo(wp(b.parent!)));
  return { by, wp, lengths };
}

describe("pull/push posing (IK)", () => {
  it("FABRIK keeps segment lengths and reaches reachable targets", () => {
    const J = [new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(2, 0, 0)];
    fabrik(J, new THREE.Vector3(1, 1, 0));
    expect(J[1]!.distanceTo(J[0]!)).toBeCloseTo(1, 9); expect(J[2]!.distanceTo(J[1]!)).toBeCloseTo(1, 9); expect(J[2]!.distanceTo(new THREE.Vector3(1, 1, 0))).toBeLessThan(1e-5);
  });

  it("reaches with the arm, never stretches, and keeps the feet planted when the body is pulled", () => {
    const { by, wp, lengths } = rig(); const L0 = lengths();
    const hand = by("RightHand"); const feet = [wp(by("LeftFoot")), wp(by("RightFoot"))];
    const st = beginDrag(hand); expect(st.pins.size).toBe(2);
    const near = wp(hand).add(new THREE.Vector3(0.1, -0.3, 0.25));
    dragJoint(hand, near, st); expect(wp(hand).distanceTo(near)).toBeLessThan(1e-3);
    const far = wp(hand).add(new THREE.Vector3(-0.6, -0.4, 0.4));
    const r = dragJoint(hand, far, st);
    expect(r.hipsMoved).toBe(true);
    lengths().forEach((l, i) => expect(l).toBeCloseTo(L0[i]!, 6));
    expect(wp(by("LeftFoot")).distanceTo(feet[0]!)).toBeLessThan(1e-3); expect(wp(by("RightFoot")).distanceTo(feet[1]!)).toBeLessThan(1e-3);
  });

  it("dragging a foot moves only that leg", () => {
    const { by, wp } = rig(); const other = wp(by("RightFoot")); const foot = by("LeftFoot");
    const st = beginDrag(foot); const t = wp(foot).add(new THREE.Vector3(0, 0.3, 0.3));
    const r = dragJoint(foot, t, st);
    expect(wp(foot).distanceTo(t)).toBeLessThan(1e-3); expect(r.hipsMoved).toBe(false); expect(wp(by("RightFoot")).distanceTo(other)).toBeLessThan(1e-9);
    expect([...r.changed].map((b) => b.name).sort()).toEqual(["LeftLeg", "LeftUpLeg"]);
  });

  it("knows which joints are limited, and keeps a knee from bending forwards", () => {
    expect(limitFor("mixamorig:LeftLeg")).toBeTruthy(); expect(limitFor("J_Bip_L_LowerLeg")).toBeTruthy(); expect(limitFor("Tail3")).toBeNull(); expect(limitFor("HeadTop_End")).toBeNull();
    const { by, wp } = rig(); const hips = by("Hips"); const rest = new Map<THREE.Bone, THREE.Quaternion>(); hips.traverse((o) => { if ((o as THREE.Bone).isBone) rest.set(o as THREE.Bone, o.quaternion.clone()); });
    const jl = new JointLimits(hips, rest); const knee = by("LeftLeg"); const foot = by("LeftFoot");
    // Fold the shin forward (foot toward the front): a knee can't do that.
    knee.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), -1.2); knee.updateMatrixWorld(true);
    expect(jl.excess(knee)).toBeGreaterThan(30); jl.clamp(knee); expect(jl.excess(knee)).toBeLessThan(0.5);
    expect(wp(foot).z - wp(knee).z).toBeLessThan(0.02);
    // The natural way (foot toward the back) is fine.
    knee.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), 1.2); knee.updateMatrixWorld(true); expect(jl.excess(knee)).toBe(0);
  });

  it("holds any pinned joint while another is pulled, and lets go when unpinned", () => {
    expect(isPinned("LeftFoot", true)).toBe(true); expect(isPinned("LeftFoot", true, { LeftFoot: false })).toBe(false); expect(isPinned("RightHand", false, { RightHand: true })).toBe(true);
    const { by, wp } = rig(); const hand = by("RightHand"); const was = wp(hand);
    const st = beginDrag(by("Hips"), { pins: { RightHand: true } }); expect(st.pins.has(hand)).toBe(true);
    dragJoint(by("Hips"), wp(by("Hips")).add(new THREE.Vector3(0, -0.1, 0.05)), st);
    expect(wp(hand).distanceTo(was)).toBeLessThan(1e-3);
    const st2 = beginDrag(by("Neck"), { pins: { LeftFoot: false, RightFoot: false } }); expect(st2.pins.size).toBe(0);
  });
});
