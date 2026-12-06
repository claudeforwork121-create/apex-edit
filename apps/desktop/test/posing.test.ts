import { describe, expect, it } from "vitest";
import type { ModelObject } from "@apex/contract";
import { evaluate, secondsToFlicks } from "@apex/contract";
import { mirrorName, mirrorRotation, findMorph, applyExpression, lipSyncTarget, speechEnvelope, applyLipSync, applyBodyPreset, keyWholePose, setBoneRotation, capturePose } from "../src/renderer/model/posing";

const model = (): ModelObject => ({ id: "m", name: "M", kind: "model", mediaId: "a", materials: [], castShadow: true, receiveShadow: true, poses: {}, locked: false,
  visible: { value: true }, transform: { position: { value: [0, 0, 0] }, rotation: { value: [0, 0, 0] }, scale: { value: [1, 1, 1] } } });

const HALO = ["Hips", "Spine", "Chest", "Neck", "Head", "Left_shoulder", "Left_arm", "Left_elbow", "Left_wrist", "Right_shoulder", "Right_arm", "Right_elbow", "Right_wrist", "IndexFinger1_L", "IndexFinger1_R", "Left_toe", "Right_toe"];
const MIXAMO = ["mixamorig:Hips", "mixamorig:Head", "mixamorig:LeftHand", "mixamorig:RightHand", "mixamorig:LeftHandIndex1", "mixamorig:RightHandIndex1"];

describe("mirroring", () => {
  it("finds the opposite bone on common rigs", () => {
    expect(mirrorName("Left_wrist", HALO)).toBe("Right_wrist");
    expect(mirrorName("IndexFinger1_L", HALO)).toBe("IndexFinger1_R");
    expect(mirrorName("mixamorig:RightHandIndex1", MIXAMO)).toBe("mixamorig:LeftHandIndex1");
    expect(mirrorName("upperarm.L", ["upperarm.L", "upperarm.R"])).toBe("upperarm.R");
    expect(mirrorName("Head", HALO)).toBeNull();
    const SKF = ["mixamorig_LeftHand_013", "mixamorig_RightHand_037", "mixamorig_LeftHandIndex1_022", "mixamorig_RightHandIndex1_046", "mixamorig_Head_06"];
    expect(mirrorName("mixamorig_LeftHand_013", SKF)).toBe("mixamorig_RightHand_037");
    expect(mirrorName("mixamorig_RightHandIndex1_046", SKF)).toBe("mixamorig_LeftHandIndex1_022");
    expect(mirrorRotation([10, 20, 30])).toEqual([10, -20, -30]);
  });
});

describe("posing", () => {
  it("keys rotations, captures and keys the whole pose", () => {
    const o = model(), tol = 1000;
    setBoneRotation(o, "Right_elbow", 0, [0, 0, 45], true, tol);
    setBoneRotation(o, "Left_toe", 0, [10, 0, 0], false, tol);
    expect(capturePose(o, 0)).toEqual({ Right_elbow: [0, 0, 45], Left_toe: [10, 0, 0] });
    expect(keyWholePose(o, secondsToFlicks(1), tol)).toBe(2);
    expect(o.poses.Left_toe!.rotation.keyframes!.length).toBe(1);
  });
});

describe("face", () => {
  const ARKIT = ["jawOpen", "mouthSmileLeft", "mouthSmileRight", "browDownLeft", "browDownRight", "eyeBlinkLeft", "eyeBlinkRight", "mouthFunnel"];
  it("matches morph names loosely", () => {
    expect(findMorph(["Fcl_MTH_A", "Fcl_EYE_Close"], "MTH_A")).toBe("Fcl_MTH_A");
    expect(findMorph(ARKIT, "JAW_OPEN")).toBe("jawOpen");
  });
  it("keys an expression and zeroes shapes it doesn't use", () => {
    const o = model();
    applyExpression(o, ARKIT, "angry", 0, 10);
    expect(evaluate(o.morphs!.browDownLeft!, 0)).toBe(1);
    applyExpression(o, ARKIT, "smile", secondsToFlicks(1), 10);
    expect(evaluate(o.morphs!.browDownLeft!, secondsToFlicks(1))).toBe(0);
    expect(evaluate(o.morphs!.mouthSmileLeft!, secondsToFlicks(1))).toBeCloseTo(0.85);
  });
  it("lip-syncs the jaw shape from speech peaks, and falls back to jaw bone or head", () => {
    expect(lipSyncTarget(ARKIT, [])).toEqual({ kind: "morph", name: "jawOpen", secondary: "mouthFunnel" });
    expect(lipSyncTarget([], ["Head", "Jaw"])).toEqual({ kind: "jaw", bone: "Jaw" });
    expect(lipSyncTarget([], HALO)).toEqual({ kind: "head", bone: "Head" });
    // 2 s at 60 buckets/s: silence, a syllable, silence.
    const peaks = new Float32Array(240);
    for (let i = 40; i < 70; i++) { peaks[2 * i] = -0.6; peaks[2 * i + 1] = 0.7; }
    const env = speechEnvelope(peaks);
    expect(env[10]).toBe(0);
    expect(env[60]!).toBeGreaterThan(0.8);
    const o = model();
    const n = applyLipSync(o, { kind: "morph", name: "jawOpen", secondary: "mouthFunnel" }, env, (i) => secondsToFlicks(i / 60));
    expect(n).toBeGreaterThan(3);
    const jaw = o.morphs!.jawOpen!;
    expect(evaluate(jaw, secondsToFlicks(0.1))).toBe(0);
    expect(evaluate(jaw, secondsToFlicks(1.0))).toBeGreaterThan(0.6);
  });
});

describe("body language", () => {
  it("nods the head and returns to the starting pose", () => {
    const o = model();
    expect(applyBodyPreset(o, HALO, "nod", 0)).toBeGreaterThan(0);
    const head = o.poses.Head!.rotation;
    expect(evaluate(head, secondsToFlicks(0.25))[0]).toBeGreaterThan(10);
    expect(evaluate(head, secondsToFlicks(1.2))).toEqual([0, 0, 0]);
    expect(applyBodyPreset(o, HALO, "shrug", 0)).toBe(3);
    expect(applyBodyPreset(model(), ["mixamorig_Head_06", "mixamorig_Neck_05"], "nod", 0)).toBe(2);
  });
});
