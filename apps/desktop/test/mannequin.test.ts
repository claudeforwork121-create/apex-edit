import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { mapRig, parseMannequinKey } from "@apex/contract";
import { buildMannequinModel, mannequinFileName } from "../src/renderer/model/mannequin";
import { exportGlb } from "../src/renderer/model/starter-maps/install";

// GLTFExporter reads its Blob through FileReader, which Node lacks.
class NodeFileReader {
  result: ArrayBuffer | string | null = null;
  onloadend: (() => void) | null = null;
  readAsArrayBuffer(b: Blob) { void b.arrayBuffer().then((r) => { this.result = r; this.onloadend?.(); }); }
  readAsDataURL(b: Blob) { void b.arrayBuffer().then((r) => { this.result = `data:${b.type};base64,${Buffer.from(r).toString("base64")}`; this.onloadend?.(); }); }
}
(globalThis as unknown as { FileReader: unknown }).FileReader ??= NodeFileReader;

describe("built-in mannequin model", () => {
  it("names its file after the height and build", () => {
    const f = mannequinFileName({ height: 1.65, build: 0.8 });
    expect(f).toMatch(/^mannequin-h165-b80-v\d+\.glb$/);
    expect(parseMannequinKey(f)).toEqual({ height: 1.65, build: 0.8 });
  });

  it("exports a skinned .glb that loads back with every bone and shape key", async () => {
    const g = buildMannequinModel({ height: 1.8 });
    const glb = await exportGlb(g);
    const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
    const gltf = await new GLTFLoader().parseAsync(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength) as ArrayBuffer, "");
    let sk: THREE.SkinnedMesh | undefined;
    gltf.scene.traverse((o) => { if ((o as THREE.SkinnedMesh).isSkinnedMesh) sk = o as THREE.SkinnedMesh; });
    expect(sk).toBeTruthy();
    const names = sk!.skeleton.bones.map((b) => b.name);
    expect(names).toContain("LeftHandPinky4"); expect(names).toContain("Hips"); expect(names).toContain("RightToe_End");
    expect(Object.keys(sk!.morphTargetDictionary ?? {}).sort()).toEqual(["eyeBlinkLeft", "eyeBlinkRight", "jawOpen"]);
    // The loaded skeleton maps for retargeting with nothing missing.
    const bones = sk!.skeleton.bones.map((b) => ({ name: b.name, ...(b.parent && (b.parent as THREE.Bone).isBone ? { parent: b.parent.name } : {}), pos: b.position.toArray() as [number, number, number] }));
    expect(mapRig(bones).missing).toEqual([]);
    // Stands 1.8 m tall on the floor.
    const box = new THREE.Box3().setFromObject(gltf.scene);
    expect(box.min.y).toBeCloseTo(0, 1); expect(box.max.y).toBeCloseTo(1.8, 1);
  });
});
