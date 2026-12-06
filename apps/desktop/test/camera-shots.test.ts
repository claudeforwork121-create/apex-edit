import { describe, expect, it } from "vitest";
import type { MediaAsset, ModelObject, ObjectWorldPose, Vec3 } from "@apex/contract";
import { evaluate } from "@apex/contract";
import {
  buildCameraShot, eulerXYZToM3, findPart, localOffset, lookRotation, m3ToEulerXYZ, quatToM3, WEAPON_BONES, HEAD_BONES, HIP_BONES,
} from "../src/renderer/model/camera-shots";

const add3 = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const r2 = (v: number[]) => v.map((x) => Math.round(x * 1000) / 1000 + 0);
const apply = (m: number[], v: Vec3): Vec3 => [m[0]! * v[0] + m[1]! * v[1] + m[2]! * v[2], m[3]! * v[0] + m[4]! * v[1] + m[5]! * v[2], m[6]! * v[0] + m[7]! * v[1] + m[8]! * v[2]];
const quatFromAxis = (axis: Vec3, deg: number): [number, number, number, number] => { const h = (deg * Math.PI) / 360, s = Math.sin(h); return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(h)]; };

/** World position of a child placed with `localOffset` under `parent` (what the engine does). */
function worldOf(parent: ObjectWorldPose, local: Vec3, viaBone: boolean): Vec3 {
  const s = viaBone ? [1, 1, 1] : parent.scale;
  const p = apply(quatToM3(parent.quaternion), [local[0] * s[0]!, local[1] * s[1]!, local[2] * s[2]!]);
  return [p[0] + parent.position[0], p[1] + parent.position[1], p[2] + parent.position[2]];
}

describe("rotation maths", () => {
  it("Euler XYZ round-trips", () => {
    for (const e of [[10, 20, 30], [-45, 80, 5], [170, -30, -90]] as Vec3[]) expect(r2(m3ToEulerXYZ(eulerXYZToM3(e)))).toEqual(r2(e));
  });
  it("lookRotation points -Z at the target", () => {
    const m = lookRotation([0, 0, 5], [0, 0, 0]);
    expect(r2(apply(m, [0, 0, -1]))).toEqual([0, 0, -1]);
    const m2 = lookRotation([3, 0, 0], [0, 0, 0]);
    expect(r2(apply(m2, [0, 0, -1]))).toEqual([-1, 0, 0]);
  });
  it("localOffset puts the child at the intended world point (bone and scaled parent)", () => {
    const parent: ObjectWorldPose = { position: [1, 2, 3], quaternion: quatFromAxis([0, 1, 0], 90), scale: [0.01, 0.01, 0.01] };
    const want: Vec3 = [2, 2.5, 3];
    const viaBone = localOffset(parent, want, eulerXYZToM3([0, 0, 0]), true);
    expect(r2(worldOf(parent, viaBone.position, true))).toEqual(r2(want));
    const viaNode = localOffset(parent, want, eulerXYZToM3([0, 0, 0]), false);
    expect(r2(worldOf(parent, viaNode.position, false))).toEqual(r2(want));
    expect(r2(viaNode.scale)).toEqual([100, 100, 100]);
    // World rotation identity under a +90° Y parent → local -90° Y.
    expect(r2(viaBone.rotation)).toEqual([0, -90, 0]);
  });
});

describe("bone picking", () => {
  const mixamo = ["mixamorig:Hips", "mixamorig:Spine", "mixamorig:Neck", "mixamorig:Head", "mixamorig:HeadTop_End", "mixamorig:LeftHand", "mixamorig:RightHand", "mixamorig:RightHandIndex1"];
  it("finds Mixamo bones", () => {
    expect(findPart(mixamo, WEAPON_BONES)).toBe("mixamorig:RightHand");
    expect(findPart(mixamo, HEAD_BONES)).toBe("mixamorig:Head");
    expect(findPart(mixamo, HIP_BONES)).toBe("mixamorig:Hips");
  });
  it("prefers a weapon bone over the hand", () => {
    expect(findPart([...mixamo, "Rifle_Root"], WEAPON_BONES)).toBe("Rifle_Root");
  });
  it("finds Halo-style wrist bones", () => {
    expect(findPart(["Hips", "Right_wrist", "Left_wrist"], WEAPON_BONES)).toBe("Right_wrist");
  });
});

describe("camera shot presets", () => {
  // A 1.8 m character facing +Z at the origin, hand at (0.3, 1.2, 0.3), head at (0, 1.6, 0).
  const subject = { id: "m", name: "Soldier", kind: "model", mediaId: "a" } as ModelObject;
  const asset = { id: "a", model: { parts: ["Hips", "Head", "RightHand"].map((n) => ({ id: n, name: n })) } } as unknown as MediaAsset;
  const ident: [number, number, number, number] = [0, 0, 0, 1];
  const poses: Record<string, ObjectWorldPose> = {
    "": { position: [0, 0, 0], quaternion: ident, scale: [1, 1, 1], bounds: { min: [-0.3, 0, -0.2], max: [0.3, 1.8, 0.2] } },
    RightHand: { position: [0.3, 1.2, 0.3], quaternion: quatFromAxis([1, 0, 0], 40), scale: [1, 1, 1] },
    Head: { position: [0, 1.6, 0], quaternion: ident, scale: [1, 1, 1] },
    Hips: { position: [0, 1, 0], quaternion: quatFromAxis([0, 1, 0], 10), scale: [1, 1, 1] },
  };
  const lookup = (id: string, bone?: string) => (id === "m" ? poses[bone ?? ""] ?? null : null);

  it("gun-locked rides the hand bone, behind and above it, looking forward", () => {
    const r = buildCameraShot("gun", subject, asset, lookup, 1, 1);
    if ("error" in r) throw new Error(r.error);
    const c = r.camera;
    expect(c.parentId).toBe("m");
    expect(c.parentBone).toBe("RightHand");
    const w = worldOf(poses.RightHand!, evaluate(c.transform.position, 0), true);
    // Viewer's right when standing behind a +Z-facing subject is -X.
    expect(r2(w)).toEqual(r2([0.18, 1.35, -0.05]));
    // Camera's world forward ≈ +Z (subject facing).
    const worldRot = (() => { const p = quatToM3(poses.RightHand!.quaternion), l = eulerXYZToM3(evaluate(c.transform.rotation, 0)); const o = new Array(9).fill(0); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) o[i * 3 + j] += p[i * 3 + k]! * l[k * 3 + j]!; return o; })();
    const fwd = apply(worldRot, [0, 0, -1]);
    expect(fwd[2]).toBeGreaterThan(0.99);
    expect(c.motionBlur.enabled).toBe(true);
  });
  it("close-up: 85 mm, f/2, focus on the eyes, eyes on the upper third, follows the hips", () => {
    const r = buildCameraShot("closeUp", subject, asset, lookup, 1, 2);
    if ("error" in r) throw new Error(r.error);
    expect(r.objects.length).toBe(3);
    const [focus, aim] = r.objects;
    expect(focus!.kind).toBe("empty");
    expect(focus!.parentBone).toBe("Head");
    expect(aim!.parentBone).toBe("Head");
    expect(evaluate(focus!.transform.position, 0)[1]).toBeCloseTo(0.08, 6);
    expect(evaluate(aim!.transform.position, 0)[1]).toBeLessThan(0.08);
    expect(r.camera.lookAtId).toBe(aim!.id);
    expect(r.camera.depthOfField.enabled).toBe(true);
    expect(r.camera.depthOfField.focusTargetId).toBe(focus!.id);
    expect(evaluate(r.camera.depthOfField.fStop, 0)).toBe(2);
    expect(evaluate(r.camera.focalLengthMm, 0)).toBe(85);
    expect(r.camera.parentBone).toBe("Hips");
    expect(r.camera.groundTrack).toBe(true);
    // In front of the face (+Z), a couple of metres away, about eye height. Ground-track reference: hips XZ at ground height, no rotation.
    const p = add3(evaluate(r.camera.transform.position, 0), [0, 0, 0]);
    expect(p[2]).toBeGreaterThan(1.5);
    expect(Math.abs(p[1] - 1.6)).toBeLessThan(0.1);
  });
  it("low tracking sits near the ground, tracks the hips along the ground and aims at the subject", () => {
    const r = buildCameraShot("lowTracking", subject, asset, lookup, 1, 3);
    if ("error" in r) throw new Error(r.error);
    expect(r.camera.parentBone).toBe("Hips");
    expect(r.camera.groundTrack).toBe(true);
    expect(r.camera.lookAtId).toBe("m");
    expect(evaluate(r.camera.transform.position, 0)[1]).toBeCloseTo(0.25, 5);
  });
  it("vehicle mount is a plain child placed beside the body; centimetre scenes scale offsets", () => {
    const r = buildCameraShot("vehicle", subject, undefined, lookup, 1, 4);
    if ("error" in r) throw new Error(r.error);
    expect(r.camera.parentBone).toBeUndefined();
    const p = evaluate(r.camera.transform.position, 0);
    expect(Math.abs(p[0])).toBeGreaterThan(0.3); // outside the body's side
    const cm = buildCameraShot("gun", subject, asset, (id, bone) => { const q = lookup(id, bone); return q && { ...q, position: q.position.map((v) => v * 100) as Vec3 }; }, 0.01, 5);
    if ("error" in cm) throw new Error(cm.error);
    expect(cm.camera.near).toBeCloseTo(2, 6);
  });
  it("reads the facing from left/right bones (rigs that face -Z)", () => {
    const a2 = { id: "a", model: { parts: ["Hips", "Head", "RightHand", "mixamorig:LeftArm", "mixamorig:RightArm"].map((n) => ({ id: n, name: n })) } } as unknown as MediaAsset;
    // Character's right arm at +X means it faces -Z.
    const lk = (id: string, bone?: string) => bone === "mixamorig:LeftArm" ? { position: [-0.2, 1.4, 0] as Vec3, quaternion: ident, scale: [1, 1, 1] as Vec3 }
      : bone === "mixamorig:RightArm" ? { position: [0.2, 1.4, 0] as Vec3, quaternion: ident, scale: [1, 1, 1] as Vec3 } : lookup(id, bone);
    const r = buildCameraShot("closeUp", subject, a2, lk, 1, 6);
    if ("error" in r) throw new Error(r.error);
    expect(evaluate(r.camera.transform.position, 0)[2]).toBeLessThan(-1.5);
  });
  it("explains a missing bone or unloaded model", () => {
    expect(buildCameraShot("gun", subject, { id: "a", model: { parts: [] } } as unknown as MediaAsset, lookup, 1, 1)).toEqual({ error: "No weapon or right-hand bone found on this model" });
    expect(buildCameraShot("gun", subject, asset, () => null, 1, 1)).toEqual({ error: "The subject isn't loaded yet" });
  });
});
