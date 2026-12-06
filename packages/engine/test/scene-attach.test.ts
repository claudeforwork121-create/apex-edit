import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { SceneGraph } from "../src/scene/scene-graph";

const F = 705_600_000;
const z = <T,>(v: T) => ({ value: v });
const tr = (p: [number, number, number] = [0, 0, 0], r: [number, number, number] = [0, 0, 0]) => ({ position: z(p), rotation: z(r), scale: z([1, 1, 1] as [number, number, number]) });

/** A rig whose "Weapon" bone moves 10 units along X over 1 s and rolls 90°. */
function rig() {
  const root = new THREE.Group();
  const bone = new THREE.Bone(); bone.name = "Weapon"; bone.scale.setScalar(0.01); // FBX cm bones
  root.add(bone);
  const clip = new THREE.AnimationClip("run", 1, [
    new THREE.VectorKeyframeTrack("Weapon.position", [0, 1], [0, 1, 0, 10, 1, 0]),
    new THREE.QuaternionKeyframeTrack("Weapon.quaternion", [0, 1], [0, 0, 0, 1, ...new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2).toArray()]),
  ]);
  return { root, animations: [clip], parts: [] };
}

function scene(keepLevel: boolean, groundTrack = false): any {
  return {
    id: "s", name: "S", activeCameraId: "cam", duration: F, unitScale: 1,
    environment: { background: { type: "color", color: [0, 0, 0, 1] }, ambient: z([1, 1, 1, 1]), groundPlane: { enabled: false, shadowOnly: true, height: 0 } },
    render: { toneMapping: "aces", exposure: z(0), shadows: "off", ambientOcclusion: false, bloom: { enabled: false, strength: 0, threshold: 1 }, antialias: "none" },
    objects: [
      { id: "m", name: "Soldier", kind: "model", mediaId: "rig", transform: tr(), visible: z(true), locked: false, materials: [], castShadow: false, receiveShadow: false, poses: {},
        animation: { clipName: "run", offset: 0, speed: z(1), loop: false, weight: z(1) } },
      { id: "cam", name: "Gun cam", kind: "camera", parentId: "m", parentBone: "Weapon", keepLevel, ...(groundTrack ? { groundTrack } : {}), transform: tr([0, 0.2, 0.5]), visible: z(true), locked: false,
        projection: "perspective", focalLengthMm: z(35), orthoHeight: z(10), near: 0.1, far: 100, depthOfField: { enabled: false, focusDistance: z(5), fStop: z(2.8) }, motionBlur: { enabled: false, shutterAngle: 180 } },
    ],
  };
}

describe("bone attachment", () => {
  const loaded = rig();
  const src = { get: () => loaded as any, request: async () => loaded as any, asset: () => ({ id: "rig" }) as any };
  it("camera follows the weapon bone rigidly (offset applied in bone space, bone scale ignored)", () => {
    const g = new SceneGraph(src, () => undefined);
    g.sync(scene(false));
    g.update(0);
    const p0 = g.objectNode("cam")!.getWorldPosition(new THREE.Vector3());
    expect(p0.toArray().map((v) => Math.round(v * 100) / 100)).toEqual([0, 1.2, 0.5]);
    g.update(F);
    const p1 = g.objectNode("cam")!.getWorldPosition(new THREE.Vector3());
    // Bone at (10,1,0) rolled 90° about Z: local +Y offset (0.2) points along -X.
    expect(p1.toArray().map((v) => Math.round(v * 100) / 100)).toEqual([9.8, 1, 0.5]);
  });
  it("keepLevel removes the roll", () => {
    const g = new SceneGraph(src, () => undefined);
    g.sync(scene(true));
    g.update(F);
    const p = g.objectNode("cam")!.getWorldPosition(new THREE.Vector3());
    expect(p.toArray().map((v) => Math.round(v * 100) / 100)).toEqual([10, 1.2, 0.5]);
  });
  it("evaluating the same time twice keeps the animated pose (held last frame, re-renders)", () => {
    const g = new SceneGraph(src, () => undefined);
    g.sync(scene(false));
    for (const t of [F, F, 2 * F, 2 * F]) {
      g.update(t);
      const p = g.objectNode("cam")!.getWorldPosition(new THREE.Vector3());
      expect(p.toArray().map((v) => Math.round(v * 100) / 100)).toEqual([9.8, 1, 0.5]);
    }
  });
  it("groundTrack follows the bone along the ground only (no height, no roll)", () => {
    const g = new SceneGraph(src, () => undefined);
    g.sync(scene(false, true));
    g.update(F);
    const p = g.objectNode("cam")!.getWorldPosition(new THREE.Vector3());
    // Bone at (10, 1, 0): x/z follow, height from the model origin (0), rotation from the model (none).
    expect(p.toArray().map((v) => Math.round(v * 100) / 100)).toEqual([10, 0.2, 0.5]);
    const q = g.objectNode("cam")!.getWorldQuaternion(new THREE.Quaternion());
    expect(Math.abs(q.w)).toBeCloseTo(1, 6);
  });
});
