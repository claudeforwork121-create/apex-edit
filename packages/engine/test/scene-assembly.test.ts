/**
 * A CAD assembly sent to 3D, end to end in Node: the kernel writes the STEP, the model loader
 * reads it like an import, and the scene graph moves each instance with the mates at scene time.
 */
import { beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { createRequire } from "node:module";
import * as THREE from "three";
import {
  FLICKS_PER_SECOND, solveAssembly, transformPoint,
  type AssemblyInstance, type AssemblyMate, type CadFeature, type CadSketchFeature, type PartDoc, type RigidPose, type Vec3,
} from "@apex/contract";
import { exportAssembly, initKernel } from "../src/cad/kernel";
import { parseModel } from "../src/scene/model-loader";
import { SceneGraph } from "../src/scene/scene-graph";

const require = createRequire(import.meta.url);
beforeAll(async () => {
  const entry = require.resolve("replicad-opencascadejs");
  const factory = (await import("replicad-opencascadejs")).default as (o: object) => Promise<unknown>;
  initKernel(await factory({ locateFile: (f: string) => path.join(path.dirname(entry), f), print: () => undefined, printErr: () => undefined }));
}, 60_000);

const S = FLICKS_PER_SECOND;
const rect = (id: string, x0: number, y0: number, x1: number, y1: number): CadSketchFeature => {
  const pts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y], i) => ({ id: `${id}p${i}`, x: x!, y: y! }));
  return { id, name: id, type: "sketch", plane: { kind: "std", name: "Top" }, points: pts, constraints: [],
    curves: pts.map((p, i) => ({ id: `${id}c${i}`, type: "line" as const, a: p.id, b: pts[(i + 1) % 4]!.id })) };
};
const ext = (id: string, sk: string, depth: number): CadFeature => ({ id, name: id, type: "extrude", sketch: sk, depth, end: "blind", op: "new" });
const base: PartDoc = { id: "base", name: "Base", units: "mm", features: [rect("s", -25, -15, 25, 15), ext("e", "s", 10)] };
const arm: PartDoc = { id: "arm", name: "Arm", units: "mm", features: [rect("s", 0, -5, 40, 5), ext("e", "s", 4)] };
const I: RigidPose = { p: [0, 0, 0], q: [0, 0, 0, 1] };
const instances: AssemblyInstance[] = [
  { id: "i1", partId: "base", name: "Base", pose: I, fixed: true },
  { id: "i2", partId: "arm", name: "Arm", pose: { p: [80, 0, 0], q: [0, 0, 0, 1] } },
];
const mates: AssemblyMate[] = [{
  id: "m", name: "Pin", type: "revolute", flip: true,
  a: { instance: "i1", connector: { origin: [0, 0, 10], z: [0, 0, 1], x: [1, 0, 0] } },
  b: { instance: "i2", connector: { origin: [0, 0, 0], z: [0, 0, -1], x: [1, 0, 0] } },
  value: { value: 0, keyframes: [{ id: "k0", t: 0, v: 0, interp: "linear" }, { id: "k1", t: 2 * S, v: 180, interp: "linear" }] },
}];

describe("CAD assembly in a 3D scene", () => {
  it("moves the arm with the keyed revolute mate, matching the solver at every time", async () => {
    const rest = solveAssembly({ instances, mates }, 0);
    const step = await exportAssembly([{ part: base, name: "Base", pose: rest.poses.i1! }, { part: arm, name: "Arm", pose: rest.poses.i2! }], "step");
    const model = await parseModel("step", step.buffer.slice(step.byteOffset, step.byteOffset + step.byteLength) as ArrayBuffer);
    const src = { get: () => model, request: async () => model, asset: () => ({ id: "asm" }) as never };
    const z = <T,>(v: T) => ({ value: v });
    const scene = {
      id: "s", name: "S", duration: 3 * S, unitScale: 0.001, objects: [{
        id: "o", name: "Assembly", kind: "model", mediaId: "asm", visible: z(true), locked: false, materials: [], castShadow: false, receiveShadow: false, poses: {},
        transform: { position: z([0, 0, 0]), rotation: z([0, 0, 0]), scale: z([1, 1, 1]) },
        assembly: { sourceId: "a", instances, mates, nodes: { i1: "Base", i2: "Arm" }, rest: rest.poses },
      }],
      environment: { background: { type: "color", color: [0, 0, 0, 1] }, ambient: z([1, 1, 1, 1]), groundPlane: { enabled: false, shadowOnly: true, height: 0 } },
      render: { toneMapping: "aces", exposure: z(0), shadows: "off", ambientOcclusion: false, bloom: { enabled: false, strength: 0, threshold: 1 }, antialias: "fxaa" },
    } as never;
    const g = new SceneGraph(src, () => undefined);
    g.sync(scene);
    // Arm corners in part space; the scene must put them where the solver does.
    const corners: Vec3[] = [[0, -5, 0], [40, -5, 0], [40, 5, 4], [0, 5, 4]];
    const armNode = () => { let n: THREE.Object3D | null = null; g.modelRootOf("o")!.traverse((c) => { if (!n && c.name === "Arm") n = c; }); return n!; };
    for (const t of [0, S / 2, S, 2 * S, S / 2]) {
      g.update(t);
      const root = g.modelRootOf("o")!; root.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(armNode());
      const sol = solveAssembly({ instances, mates }, t);
      const want = new THREE.Box3().setFromPoints(corners.map((c) => new THREE.Vector3(...transformPoint(sol.poses.i2!, c))));
      for (const k of ["min", "max"] as const) for (const ax of ["x", "y", "z"] as const) expect(Math.abs(box[k][ax] - want[k][ax])).toBeLessThan(1e-3);
      // The base never moves.
      const bb = new THREE.Box3().setFromObject(root.getObjectByName("Base")!);
      expect(bb.min.toArray().map((v) => Math.round(v * 1e4) / 1e4)).toEqual([-25, -15, 0]);
    }
    // At 1 s the arm has turned 90° (points along +Y), at 2 s 180° (along -X).
    g.update(S); let b = new THREE.Box3().setFromObject(armNode());
    expect(b.max.y).toBeCloseTo(40, 3); expect(b.min.z).toBeCloseTo(10, 3);
    g.update(2 * S); b = new THREE.Box3().setFromObject(armNode());
    expect(b.min.x).toBeCloseTo(-40, 3);
    // A hidden instance hides its node.
    g.sync({ ...(scene as object), objects: [{ ...(scene as { objects: object[] }).objects[0], assembly: { sourceId: "a", instances: [instances[0], { ...instances[1]!, hidden: true }], mates, nodes: { i1: "Base", i2: "Arm" }, rest: rest.poses } }] } as never);
    g.update(0); expect(armNode().visible).toBe(false);
  });
});

describe("CAD assembly relations in a 3D scene", () => {
  it("a gear relation sent with the assembly turns the driven part with the keyed driver", async () => {
    const all: AssemblyInstance[] = [...instances, { id: "i3", partId: "arm", name: "Arm 2", pose: { p: [0, 80, 0], q: [0, 0, 0, 1] } }];
    const driven: AssemblyMate = { id: "m2", name: "Pin 2", type: "revolute", flip: true, value: { value: 0 },
      a: { instance: "i1", connector: { origin: [20, 0, 10], z: [0, 0, 1], x: [1, 0, 0] } },
      b: { instance: "i3", connector: { origin: [0, 0, 0], z: [0, 0, -1], x: [1, 0, 0] } } };
    const allMates = [...mates, driven];
    const relations = [{ id: "g", name: "Gear 1", type: "gear" as const, a: { mate: "m" }, b: { mate: "m2" }, ratio: 0.5, reverse: true }];
    const rest = solveAssembly({ instances: all, mates: allMates, relations }, 0);
    const step = await exportAssembly([
      { part: base, name: "Base", pose: rest.poses.i1! }, { part: arm, name: "Arm", pose: rest.poses.i2! }, { part: arm, name: "Arm 2", pose: rest.poses.i3! },
    ], "step");
    const model = await parseModel("step", step.buffer.slice(step.byteOffset, step.byteOffset + step.byteLength) as ArrayBuffer);
    const src = { get: () => model, request: async () => model, asset: () => ({ id: "asm" }) as never };
    const z = <T,>(v: T) => ({ value: v });
    const scene = {
      id: "s", name: "S", duration: 3 * S, unitScale: 0.001, objects: [{
        id: "o", name: "Assembly", kind: "model", mediaId: "asm", visible: z(true), locked: false, materials: [], castShadow: false, receiveShadow: false, poses: {},
        transform: { position: z([0, 0, 0]), rotation: z([0, 0, 0]), scale: z([1, 1, 1]) },
        assembly: { sourceId: "a", instances: all, mates: allMates, relations, nodes: { i1: "Base", i2: "Arm", i3: "Arm 2" }, rest: rest.poses },
      }],
      environment: { background: { type: "color", color: [0, 0, 0, 1] }, ambient: z([1, 1, 1, 1]), groundPlane: { enabled: false, shadowOnly: true, height: 0 } },
      render: { toneMapping: "aces", exposure: z(0), shadows: "off", ambientOcclusion: false, bloom: { enabled: false, strength: 0, threshold: 1 }, antialias: "fxaa" },
    } as never;
    const g = new SceneGraph(src, () => undefined);
    g.sync(scene);
    const corners: Vec3[] = [[0, -5, 0], [40, -5, 0], [40, 5, 4], [0, 5, 4]];
    const node = (name: string) => { let n: THREE.Object3D | null = null; g.modelRootOf("o")!.traverse((c) => { if (!n && c.name === name) n = c; }); return n!; };
    for (const t of [0, S / 2, S, 2 * S]) {
      g.update(t); g.modelRootOf("o")!.updateMatrixWorld(true);
      const sol = solveAssembly({ instances: all, mates: allMates, relations }, t);
      expect(sol.values.m2).toBeCloseTo(-0.5 * sol.values.m!, 9);
      const box = new THREE.Box3().setFromObject(node("Arm 2"));
      const want = new THREE.Box3().setFromPoints(corners.map((c) => new THREE.Vector3(...transformPoint(sol.poses.i3!, c))));
      for (const k of ["min", "max"] as const) for (const ax of ["x", "y", "z"] as const) expect(Math.abs(box[k][ax] - want[k][ax])).toBeLessThan(1e-3);
    }
    // At 2 s the driver has turned 180°, so the driven arm has turned -90° (points along -Y from x = 20).
    g.update(2 * S); const b = new THREE.Box3().setFromObject(node("Arm 2"));
    expect(b.min.y).toBeCloseTo(-40, 3); expect(b.min.x).toBeCloseTo(15, 3);
  }, 60_000);
});
