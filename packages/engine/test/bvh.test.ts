import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { parseBvh } from "../src/scene/bvh";
import { modelFormatFromPath, kindFromPath } from "../src/core/formats";

// A tiny CMU-style file: inch-like units, ZYX channels, two frames.
const BVH = `HIERARCHY
ROOT Hips
{
  OFFSET 0 0 0
  CHANNELS 6 Xposition Yposition Zposition Zrotation Yrotation Xrotation
  JOINT LeftUpLeg
  {
    OFFSET 1.7 -1.8 0
    CHANNELS 3 Zrotation Yrotation Xrotation
    JOINT LeftLeg
    {
      OFFSET 0 -7.4 0
      CHANNELS 3 Zrotation Yrotation Xrotation
      End Site
      {
        OFFSET 0 -7.2 0
      }
    }
  }
  JOINT Spine
  {
    OFFSET 0 2 0
    CHANNELS 3 Zrotation Yrotation Xrotation
    JOINT Head
    {
      OFFSET 0 12 0
      CHANNELS 3 Zrotation Yrotation Xrotation
      End Site
      {
        OFFSET 0 3 0
      }
    }
  }
}
MOTION
Frames: 2
Frame Time: 0.008333
0 17 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
10 17 0 0 0 0 0 0 30 0 0 0 0 0 0 0 0 0
`;

describe("BVH import", () => {
  it("is a model format", () => {
    expect(kindFromPath("C:/mocap/02_01.BVH")).toBe("model3d");
    expect(modelFormatFromPath("02_01.bvh")).toBe("bvh");
  });
  it("loads the skeleton in metres with unique end names, a clip and a visible figure", async () => {
    const m = await parseBvh(BVH, "02_01");
    const names: string[] = []; let meshes = 0;
    m.root.traverse((o) => { if ((o as THREE.Bone).isBone) names.push(o.name); if ((o as THREE.Mesh).isMesh) meshes++; });
    expect(names).toEqual(["Hips", "LeftUpLeg", "LeftLeg", "LeftLeg_End", "Spine", "Head", "Head_End"]);
    expect(meshes).toBeGreaterThan(4);
    const box = new THREE.Box3(); m.root.updateMatrixWorld(true);
    const v = new THREE.Vector3(); m.root.traverse((o) => { if ((o as THREE.Bone).isBone) box.expandByPoint(o.getWorldPosition(v)); });
    expect(box.max.y - box.min.y).toBeCloseTo(1.75, 2);
    expect(m.animations).toHaveLength(1);
    const clip = m.animations[0]!;
    expect(clip.name).toBe("02_01"); expect(clip.duration).toBeCloseTo(0.00833, 4);
    // Root travel is scaled with the skeleton.
    const hp = clip.tracks.find((t) => t.name === "Hips.position")!;
    expect(hp.values[3]! - hp.values[0]!).toBeCloseTo(10 * m.scale, 5);
  });
});
