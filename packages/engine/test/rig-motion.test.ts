import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { buildMannequin, mapRig } from "@apex/contract";
import { sampleModelMotion } from "../src/scene/rig-motion";

/** The mannequin as a skinned three.js model, bound at its T-pose. */
function mannequinModel() {
  const m = buildMannequin();
  const bones = new Map<string, THREE.Bone>();
  for (const b of m.bones) { const o = new THREE.Bone(); o.name = b.name; o.position.set(...b.pos!); bones.set(b.name, o); }
  const root = new THREE.Group(); const arm = new THREE.Group(); arm.name = "Armature"; root.add(arm);
  for (const b of m.bones) (b.parent ? bones.get(b.parent)! : arm).add(bones.get(b.name)!);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(m.positions, 3));
  g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(m.skinIndex, 4));
  g.setAttribute("skinWeight", new THREE.Float32BufferAttribute(m.skinWeight, 4));
  g.setIndex(m.indices);
  const mesh = new THREE.SkinnedMesh(g, new THREE.MeshBasicMaterial()); root.add(mesh);
  root.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton(m.bones.map((b) => bones.get(b.name)!)));
  return { root, bones, mesh };
}

describe("skeletons for copying motion", () => {
  it("uses the bind pose as rest even when the file's nodes hold a posed frame", () => {
    const { root, bones } = mannequinModel();
    bones.get("LeftUpLeg")!.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), -0.6); // saved bent
    const mm = sampleModelMotion({ root, animations: [] })!;
    const leg = mm.bones.find((b) => b.name === "LeftUpLeg")!;
    expect(Math.abs(leg.rot![3])).toBeCloseTo(1, 6);
    expect(mapRig(mm.bones).missing).toEqual([]);
    // The cached model is left alone.
    expect(bones.get("LeftUpLeg")!.quaternion.w).toBeLessThan(0.99);
    // Torso radius from the mesh, in metres.
    expect(mm.torsoRadius).toBeGreaterThan(0.06); expect(mm.torsoRadius).toBeLessThan(0.16);
    expect(mm.frames).toBeUndefined();
  });

  it("samples a clip into per-frame rotations and hips position", () => {
    const { root } = mannequinModel();
    const q0 = new THREE.Quaternion(), q1 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -1.2);
    const clip = new THREE.AnimationClip("Wave", 2, [
      new THREE.QuaternionKeyframeTrack("LeftArm.quaternion", [0, 2], [...q0.toArray(), ...q1.toArray()]),
      new THREE.VectorKeyframeTrack("Hips.position", [0, 2], [0, 1, 0, 0, 1, 1]),
    ]);
    const mm = sampleModelMotion({ root, animations: [clip] }, { clipName: "Wave", fps: 10 })!;
    expect(mm.fps).toBe(10);
    expect(mm.frames).toHaveLength(21);
    const last = mm.frames![20]!;
    expect(new THREE.Quaternion(...last.rot.LeftArm!).angleTo(q1)).toBeLessThan(0.01);
    expect(last.hips![2]).toBeCloseTo(1, 2);
    expect(mm.frames![10]!.hips![2]).toBeCloseTo(0.5, 2);
    // Unknown clip: the skeleton only.
    expect(sampleModelMotion({ root, animations: [clip] }, { clipName: "Nope" })!.frames).toBeUndefined();
  });
});
