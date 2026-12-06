import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { SceneGraph } from "../src/scene/scene-graph";
import { cocRadius, type DofInfo } from "../src/scene/dof";

const F = 705_600_000;
const z = <T,>(v: T) => ({ value: v });
const tr = (p: [number, number, number] = [0, 0, 0], r: [number, number, number] = [0, 0, 0]) => ({ position: z(p), rotation: z(r), scale: z([1, 1, 1] as [number, number, number]) });

describe("physical depth of field", () => {
  const dof: DofInfo = { focus: 2, fStop: 2, focalMm: 85, unitScale: 1 };
  it("is sharp on the focus plane, signed in front/behind", () => {
    expect(cocRadius(dof, 2)).toBeCloseTo(0, 9);
    expect(cocRadius(dof, 1.5)).toBeLessThan(0);
    expect(cocRadius(dof, 5)).toBeGreaterThan(0);
  });
  it("matches the thin-lens formula (85 mm f/2 at 2 m, background at infinity)", () => {
    // c = f^2 / (N (s - f)) = 0.085^2 / (2 * 1.915) m on a 24 mm-high sensor; radius = c / 2.
    expect(cocRadius(dof, 1e9)).toBeCloseTo((0.5 * 0.085 ** 2) / (2 * 1.915) / 0.024, 6);
  });
  it("uses metres: centimetre scenes give the same blur", () => {
    const cm: DofInfo = { ...dof, focus: 200, unitScale: 0.01 };
    expect(cocRadius(cm, 500)).toBeCloseTo(cocRadius(dof, 5), 9);
  });
  it("stopping down and wider lenses blur less", () => {
    expect(Math.abs(cocRadius({ ...dof, fStop: 8 }, 10))).toBeLessThan(Math.abs(cocRadius(dof, 10)) / 3.9);
    expect(Math.abs(cocRadius({ ...dof, focalMm: 24 }, 10))).toBeLessThan(Math.abs(cocRadius(dof, 10)) / 10);
  });
});

function sceneWith(objects: any[]): any {
  return {
    id: "s", name: "S", activeCameraId: "cam", duration: F, unitScale: 1,
    environment: { background: { type: "color", color: [0, 0, 0, 1] }, ambient: z([1, 1, 1, 1]), groundPlane: { enabled: false, shadowOnly: true, height: 0 } },
    render: { toneMapping: "aces", exposure: z(0), shadows: "off", ambientOcclusion: false, bloom: { enabled: false, strength: 0, threshold: 1 }, antialias: "none" },
    objects,
  };
}
const camera = (extra: any = {}) => ({ id: "cam", name: "Cam", kind: "camera", transform: tr([0, 1, 10]), visible: z(true), locked: false,
  projection: "perspective", focalLengthMm: z(50), orthoHeight: z(10), near: 0.1, far: 100,
  depthOfField: { enabled: true, focusDistance: z(3), fStop: z(2.8) }, motionBlur: { enabled: false, shutterAngle: 180 }, ...extra });

describe("autofocus on a target", () => {
  const empty = { get: () => null, request: async () => null, asset: () => undefined };
  it("keeps the focus plane on the target as it moves", () => {
    const target = { id: "t", name: "T", kind: "empty", transform: { position: { value: [0, 1, 0], keyframes: [{ id: "a", t: 0, v: [0, 1, 0], interp: "linear" }, { id: "b", t: F, v: [0, 1, -6], interp: "linear" }] }, rotation: z([0, 0, 0]), scale: z([1, 1, 1]) }, visible: z(true), locked: false };
    const g = new SceneGraph(empty, () => undefined);
    g.sync(sceneWith([target, camera({ lookAtId: "t", depthOfField: { enabled: true, focusDistance: z(3), fStop: z(2.8), focusTargetId: "t" } })]));
    g.update(0);
    expect((g.cameraOf("cam")!.userData.dof as DofInfo).focus).toBeCloseTo(10, 5);
    g.update(F);
    expect((g.cameraOf("cam")!.userData.dof as DofInfo).focus).toBeCloseTo(16, 5);
    expect((g.cameraOf("cam")!.userData.dof as DofInfo).focalMm).toBe(50);
  });
  it("uses the fixed distance without a target", () => {
    const g = new SceneGraph(empty, () => undefined);
    g.sync(sceneWith([camera()]));
    g.update(0);
    expect((g.cameraOf("cam")!.userData.dof as DofInfo).focus).toBe(3);
  });
  it("focuses on a model's upper body and reports posed world bounds and bone poses", () => {
    const root = new THREE.Group();
    const bone = new THREE.Bone(); bone.name = "mixamorig:Head"; bone.position.set(0, 1.7, 0); root.add(bone);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.5, 2, 0.3).translate(0, 1, 0), new THREE.MeshBasicMaterial()); root.add(mesh);
    const src = { get: () => ({ root, animations: [], parts: [] }) as any, request: async () => null, asset: () => ({ id: "m" }) as any };
    const model = { id: "m", name: "Guy", kind: "model", mediaId: "m", transform: tr([0, 0, 0]), visible: z(true), locked: false, materials: [], castShadow: false, receiveShadow: false, poses: {} };
    const g = new SceneGraph(src, () => undefined);
    g.sync(sceneWith([model, camera({ depthOfField: { enabled: true, focusDistance: z(3), fStop: z(2.8), focusTargetId: "m" } })]));
    g.update(0);
    // Camera at z=10 looking down -Z: the box front face is at z=0.15 but focus uses the centre plane.
    expect((g.cameraOf("cam")!.userData.dof as DofInfo).focus).toBeCloseTo(10, 4);
    const pose = g.worldPose("m")!;
    expect(pose.bounds!.min.map((v) => Math.round(v * 100) / 100)).toEqual([-0.25, 0, -0.15]);
    expect(pose.bounds!.max.map((v) => Math.round(v * 100) / 100)).toEqual([0.25, 2, 0.15]);
    // Bone lookup ignores rig prefixes.
    expect(g.worldPose("m", "head")!.position.map((v) => Math.round(v * 100) / 100)).toEqual([0, 1.7, 0]);
    expect(g.worldPose("m", "nope")).toBeNull();
  });
});
