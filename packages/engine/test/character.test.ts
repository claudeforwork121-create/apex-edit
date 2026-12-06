import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import * as THREE from "three";
import { modelInfo, parseModel } from "../src/scene/model-loader";
import { SceneGraph } from "../src/scene/scene-graph";

const g = globalThis as { ProgressEvent?: unknown };
if (!g.ProgressEvent) g.ProgressEvent = class extends Event {};
const F = 705_600_000;
const z = <T,>(v: T) => ({ value: v });

describe("character animation on a real rig (RobotExpressive, CC0)", async () => {
  const buf = fs.readFileSync(path.join(__dirname, "fixtures/RobotExpressive.glb"));
  const m = await parseModel("glb", buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
  const info = modelInfo("glb", m);

  it("lists bones (parents first) and face shapes", () => {
    expect(info.bones!.length).toBeGreaterThan(20);
    const names = info.bones!.map((b) => b.name);
    const hand = info.bones!.find((b) => b.parent);
    expect(names.indexOf(hand!.parent!)).toBeLessThan(names.indexOf(hand!.name));
    expect(info.morphTargets).toEqual(expect.arrayContaining(["Angry", "Surprised", "Sad"]));
  });

  it("applies keyframed blend shapes and per-bone poses", () => {
    const src = { get: () => m, request: async () => m, asset: () => ({ id: "r", kind: "model3d", model: info }) as any };
    const sg = new SceneGraph(src, () => undefined);
    const head = info.bones!.find((b) => /^Head$/i.test(b.name))!.name;
    const obj: any = { id: "bot", name: "Bot", kind: "model", mediaId: "r", transform: { position: z([0, 0, 0]), rotation: z([0, 0, 0]), scale: z([1, 1, 1]) }, visible: z(true), locked: false,
      materials: [], castShadow: false, receiveShadow: false,
      poses: { [head]: { position: z([0, 0, 0]), rotation: { value: [0, 0, 0], keyframes: [{ id: "a", t: 0, v: [0, 0, 0], interp: "linear" }, { id: "b", t: F, v: [0, 90, 0], interp: "linear" }] }, scale: z([1, 1, 1]) } },
      morphs: { Angry: { value: 0, keyframes: [{ id: "c", t: 0, v: 0, interp: "linear" }, { id: "d", t: F, v: 1, interp: "linear" }] } } };
    const scene: any = { id: "s", name: "S", objects: [obj], duration: F, unitScale: 1, environment: { background: { type: "color", color: [0, 0, 0, 1] }, ambient: z([1, 1, 1, 1]), groundPlane: { enabled: false, shadowOnly: true, height: 0 } },
      render: { toneMapping: "aces", exposure: z(0), shadows: "off", ambientOcclusion: false, bloom: { enabled: false, strength: 0, threshold: 1 }, antialias: "fxaa" } };
    sg.sync(scene);
    const influence = () => { let v = -1; sg.objectNode("bot")!.traverse((o) => { const mm = o as THREE.Mesh; if (mm.morphTargetDictionary?.Angry !== undefined) v = mm.morphTargetInfluences![mm.morphTargetDictionary.Angry]!; }); return v; };
    const headYaw = () => { const b = sg.boneNode("bot", head)!; const rest = new THREE.Quaternion(); sg.update(0); rest.copy(b.quaternion); return rest; };
    sg.update(F / 2);
    expect(influence()).toBeCloseTo(0.5, 5);
    const q0 = headYaw();
    sg.update(F);
    const q1 = sg.boneNode("bot", head)!.quaternion.clone();
    expect(influence()).toBeCloseTo(1, 5);
    expect(THREE.MathUtils.radToDeg(q0.angleTo(q1))).toBeCloseTo(90, 1);
  });
});
