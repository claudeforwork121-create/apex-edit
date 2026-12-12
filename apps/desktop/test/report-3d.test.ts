import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { describeMeshes, formatReport } from "../src/renderer/model/help/report-3d";
import { recentErrors, recentLog, recordError, recordWarning } from "../src/renderer/model/help/error-log";

describe("Report a 3D problem", () => {
  it("lists each mesh with skinning, material, textures and bounds", () => {
    const root = new THREE.Group();
    const g = new THREE.BoxGeometry(1, 2, 1);
    const tex = new THREE.Texture({ width: 2048, height: 1024 } as never); tex.name = "armor";
    const bone = new THREE.Bone();
    const skinned = new THREE.SkinnedMesh(g, new THREE.MeshStandardMaterial({ map: tex })); skinned.name = "Body"; skinned.add(bone); skinned.bind(new THREE.Skeleton([bone]));
    const plain = new THREE.Mesh(new THREE.SphereGeometry(0.5), new THREE.MeshBasicMaterial()); plain.name = "Visor"; plain.visible = false; plain.frustumCulled = false; plain.position.set(0, 3, 0);
    root.add(skinned, plain);
    const m = describeMeshes(root);
    expect(m.map((x) => x.name)).toEqual(["Body", "Visor"]);
    expect(m[0]).toMatchObject({ skinned: true, bones: 1, material: "MeshStandardMaterial", vertices: 24, visible: true });
    expect(m[0]!.textures).toEqual(["map: armor 2048×1024"]);
    expect(m[1]).toMatchObject({ skinned: false, visible: false, frustumCulled: false });
    expect(m[1]!.sphere!.centre[1]).toBeCloseTo(3);
    const text = formatReport({ app: "Apex Edit test", platform: "test", gl: { error: "WebGL isn't available in this window." }, asset: null, meshes: null, log: [] });
    expect(text).toContain("WebGL isn't available");
    expect(text).toContain("(none selected)");
  });
  it("keeps warnings alongside errors, but Ask Apex only sees errors", () => {
    recordWarning("THREE.WebGLProgram: shader warning");
    recordError("Something broke");
    expect(recentLog().slice(-2).map((e) => e.level)).toEqual(["warning", "error"]);
    expect(recentErrors().some((e) => e.message.includes("shader"))).toBe(false);
  });
});
