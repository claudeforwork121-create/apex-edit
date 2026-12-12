import { describe, expect, it } from "vitest";
import { buildMannequin, mannequinLandmarks, mocapRig, projectLandmarks, quatFromAxisAngle, secondsToFlicks, type MediaAsset, type ModelObject, type PoseTrack, type Quat } from "@apex/contract";
import { applyCapture, bakeCapture, DEFAULT_CAPTURE, deleteTake, solveCapture, switchTake } from "../src/renderer/model/mocap-capture";

const v = (x: number, y: number, z: number) => ({ value: [x, y, z] as [number, number, number] });
const model = (): ModelObject => ({ id: "m", kind: "model", name: "Hero", mediaId: "dst", poses: {}, morphs: {}, materials: [], castShadow: true, receiveShadow: true, transform: { position: v(0, 0, 0), rotation: v(0, 0, 0), scale: v(1, 1, 1) } } as unknown as ModelObject);
const m = buildMannequin({ height: 1.7 });
const asset = { id: "dst", name: "Hero", kind: "model3d", path: "", sizeBytes: 0, duration: 0, importedAt: "", model: { format: "glb", meshCount: 1, triangleCount: 1, materialCount: 1, bounds: { min: [0, 0, 0], max: [1, 1, 1] }, animations: [], hasSkeleton: true, bones: m.bones as never, parts: [] } } as unknown as MediaAsset;

/** A filmed person waving (perfect tracker points). */
function waveTrack(): PoseTrack {
  const rig = mocapRig(1.8); const hy = rig.P.get("Hips")![1];
  const cam = { eye: [0.5, 1.1, 4] as [number, number, number], target: [0, 1, 0] as [number, number, number], fov: 70, width: 1280, height: 720 };
  return { version: 1, fps: 30, width: 1280, height: 720, start: 0, model: "heavy", frames: Array.from({ length: 45 }, (_v, t) => {
    const rot: Record<string, Quat> = { LeftArm: quatFromAxisAngle([0, 0, 1], -1.3), RightArm: quatFromAxisAngle([0, 0, 1], 0.3 + 0.4 * Math.sin(t / 5)) };
    return { t: t / 30, poses: [projectLandmarks(mannequinLandmarks(rig, { rot, hips: [0, hy, 0] }), cam)] };
  }) };
}

describe("capture from video", () => {
  it("bakes a capture as a new take and keeps the earlier animation", () => {
    const o = model();
    o.poses.LeftArm = { position: v(0, 0, 0), rotation: { value: [0, 0, 0], keyframes: [{ id: "k", t: 0, v: [0, 0, -50], interp: "linear" }] }, scale: v(1, 1, 1) } as never;
    const res = solveCapture(waveTrack(), DEFAULT_CAPTURE);
    if ("error" in res) throw new Error(res.error);
    const r = bakeCapture(res, "Wave", { asset, motion: { bones: m.bones } }, secondsToFlicks(1), DEFAULT_CAPTURE);
    if ("error" in r) throw new Error(r.error);
    expect(r.bones).toBeGreaterThan(10);
    applyCapture(o, r, true);
    expect(o.takes).toHaveLength(1);
    expect(o.takes![0]!.poses.LeftArm!.rotation.keyframes![0]!.v).toEqual([0, 0, -50]);
    expect(o.takeName).toBe("Take 1");
    expect(o.poses.RightArm?.rotation.keyframes?.[0]?.t).toBe(secondsToFlicks(1));
    // Switch back and forth.
    switchTake(o, o.takes![0]!.id);
    expect(o.takeName).toBe("Before capture");
    expect(o.poses.LeftArm!.rotation.keyframes![0]!.v).toEqual([0, 0, -50]);
    expect(o.takes![0]!.name).toBe("Take 1");
    switchTake(o, o.takes![0]!.id);
    expect(o.takeName).toBe("Take 1");
    deleteTake(o, o.takes![0]!.id);
    expect(o.takes).toBeUndefined();
  });

  it("every-frame keys keep more keys than reduced keys", () => {
    const res = solveCapture(waveTrack(), DEFAULT_CAPTURE);
    if ("error" in res) throw new Error(res.error);
    const count = (k: "every" | "reduced") => { const r = bakeCapture(res, "Wave", { asset, motion: { bones: m.bones } }, 0, { ...DEFAULT_CAPTURE, keyRate: k }); if ("error" in r) throw new Error(r.error); return Object.values(r.keys).reduce((s, b) => s + (b.rotation?.length ?? 0), 0); };
    expect(count("every")).toBeGreaterThan(count("reduced"));
  });
});
