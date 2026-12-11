import { describe, expect, it } from "vitest";
import { checkJointLimit, limitFor, limitSide, quatFromAxisAngle, ROLE_LIMIT_NAME } from "../src";
import type { Quat, Vec3 } from "../src";

const body = { left: [1, 0, 0] as Vec3, up: [0, 1, 0] as Vec3, fwd: [0, 0, 1] as Vec3 };
const ID: Quat = [0, 0, 0, 1];

describe("joint limits", () => {
  it("reads game-rig joint names", () => {
    for (const n of ["L_UpperArm_Jnt_44", "R_LowerArmIK_Jnt_66", "L_Thumb01_Jnt_26", "L_Index02_Jnt_28", "UpperSpine_Jnt_70", "L_Toes_Jnt_13", "R_Shin_Jnt_19", "Neck_Jnt_23"]) expect(limitFor(n), n).toBeTruthy();
    expect(limitSide("R_Shin_Jnt_19")).toBe(-1); expect(limitSide("L_Foot_Jnt_14")).toBe(1);
    expect(limitFor("Tail3")).toBeNull(); expect(limitFor("HeadTop_End")).toBeNull();
  });

  it("knows every retarget role by a name the table reads", () => {
    for (const [role, n] of Object.entries(ROLE_LIMIT_NAME)) expect(limitFor(n), role).toBeTruthy();
  });

  it("lets a hinge whose rest pose is bent straighten fully", () => {
    // Upper arm along +X; the forearm's rest bends 20° forward. Straightening is 20° "back" from rest.
    const b = 20 * Math.PI / 180; const dirL: Vec3 = [Math.cos(b), 0, Math.sin(b)];
    const straight = quatFromAxisAngle([0, 1, 0], 20), past = quatFromAxisAngle([0, 1, 0], 30);
    expect(checkJointLimit("LeftForeArm", straight, ID, dirL, ID, body).over).toBeCloseTo(12, 0);
    expect(checkJointLimit("LeftForeArm", straight, ID, dirL, ID, body, 0, [1, 0, 0]).over).toBeLessThan(0.01);
    expect(checkJointLimit("LeftForeArm", past, ID, dirL, ID, body, 0, [1, 0, 0]).over).toBeCloseTo(2, 0);
  });

  it("widens real ranges by the slack, but never a knee bending backwards", () => {
    const arm: Vec3 = [1, 0, 0];
    const back = quatFromAxisAngle([0, 1, 0], 75); // arm swung back 75°, table allows 50
    expect(checkJointLimit("LeftArm", back, ID, arm, ID, body).over).toBeCloseTo(25, 0);
    expect(checkJointLimit("LeftArm", back, ID, arm, ID, body, 25).over).toBeLessThan(0.01);
    const shin: Vec3 = [0, -1, 0];
    const wrong = quatFromAxisAngle([1, 0, 0], -40); // shin swung forward: knee bent the wrong way
    expect(checkJointLimit("LeftLeg", wrong, ID, shin, ID, body, 60).over).toBeGreaterThan(30);
  });
});
