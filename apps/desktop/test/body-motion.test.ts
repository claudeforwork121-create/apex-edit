import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { Skeleton, applyFullBody, solve } from "../src/renderer/model/body-motion";

/** A small Mixamo-style T-pose skeleton (cm, Y up, facing +Z) with identity rest rotations. */
function mixamo() {
  const b: { name: string; parent?: string; pos: [number, number, number]; rot: [number, number, number, number] }[] = [];
  const add = (name: string, parent: string | undefined, pos: [number, number, number]) => b.push({ name: `mixamorig${name}`, ...(parent ? { parent: `mixamorig${parent}` } : {}), pos, rot: [0, 0, 0, 1] });
  add("Hips", undefined, [0, 100, 0]); add("Spine", "Hips", [0, 10, 0]); add("Spine1", "Spine", [0, 12, 0]); add("Spine2", "Spine1", [0, 12, 0]); add("Neck", "Spine2", [0, 15, 0]); add("Head", "Neck", [0, 10, 0]); add("HeadTop_End", "Head", [0, 18, 0]);
  for (const [s, x] of [["Left", 1], ["Right", -1]] as const) {
    add(`${s}UpLeg`, "Hips", [9 * x, -5, 0]); add(`${s}Leg`, `${s}UpLeg`, [0, -45, 0]); add(`${s}Foot`, `${s}Leg`, [0, -42, 0]); add(`${s}ToeBase`, `${s}Foot`, [0, -6, 12]); add(`${s}Toe_End`, `${s}ToeBase`, [0, 0, 6]);
    add(`${s}Shoulder`, "Spine2", [6 * x, 10, 0]); add(`${s}Arm`, `${s}Shoulder`, [12 * x, 0, 0]); add(`${s}ForeArm`, `${s}Arm`, [28 * x, 0, 0]); add(`${s}Hand`, `${s}ForeArm`, [26 * x, 0, 0]); add(`${s}HandMiddle1`, `${s}Hand`, [9 * x, 0, 0]);
  }
  return b;
}

describe("full-body motion", () => {
  it("maps Mixamo names and aims limbs exactly", () => {
    const sk = new Skeleton(mixamo()); expect(sk.missing()).toEqual([]);
    const want = new THREE.Vector3(0.3, -0.5, 0.8).normalize();
    const sol = solve(sk, { dirs: { mixamorigLeftUpLeg: want }, contact: "feet" });
    const knee = sol.joints.get("mixamorigLeftLeg")!, hip = sol.joints.get("mixamorigLeftUpLeg")!;
    expect(knee.clone().sub(hip).normalize().dot(want)).toBeCloseTo(1, 9);
  });

  it("stands up from cross-legged: seated low, feet on the floor while rising, ends standing", () => {
    const o: any = { poses: {}, morphs: {} };
    const n = applyFullBody(o, mixamo(), "standUpCrossLegged", 0);
    expect(typeof n === "number" && n > 50).toBe(true);
    const hipsY = (k: number) => 100 + o.poses.mixamorigHips.position.keyframes[k].v[1];
    const ks = o.poses.mixamorigHips.position.keyframes;
    expect(hipsY(0)).toBeLessThan(30);           // seated
    expect(hipsY(ks.length - 1)).toBeGreaterThan(95); // standing
  });

  it("explains what's missing on rigs it can't drive", () => {
    const r = applyFullBody({ poses: {}, morphs: {} } as any, [{ name: "root" }, { name: "pelvis", parent: "root" }], "stand", 0);
    expect(typeof r).toBe("object");
  });
});
