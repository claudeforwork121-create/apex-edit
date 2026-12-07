import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { encodePaint, type ModelObject, type Scene3D } from "@apex/contract";
import { simulate, type SimGraph } from "../src/scene/physics/simulate";
import { buildLattice, setVelocity, stepSoft } from "../src/scene/physics/softbody";

const F = 705_600_000;
const z = <T,>(value: T) => ({ value });
const tr = { position: z<[number, number, number]>([0, 0, 0]), rotation: z<[number, number, number]>([0, 0, 0]), scale: z<[number, number, number]>([1, 1, 1]) };
const model = (id: string, extra: Partial<ModelObject> = {}): ModelObject => ({ id, name: id, kind: "model", mediaId: id, transform: tr, visible: z(true), locked: false, materials: [], castShadow: true, receiveShadow: true, poses: {}, ...extra });
const scene = (objects: ModelObject[], seconds: number) => ({
  id: "s", name: "S", duration: seconds * F, unitScale: 1, objects,
  environment: { background: { type: "color", color: [0, 0, 0, 1] }, ambient: z([1, 1, 1, 1]), groundPlane: { enabled: true, shadowOnly: true, height: 0 } },
  render: {}, physics: { gravity: [0, -9.81, 0], events: [] },
}) as unknown as Scene3D;

/** A pizza slice (crust at x = −0.15, tip at x = +0.12), 1.2 cm thick, lying flat at height y. */
function slice(y: number): THREE.Group {
  const sh = new THREE.Shape(); sh.moveTo(-0.15, -0.09); sh.lineTo(0.12, 0); sh.lineTo(-0.15, 0.09); sh.closePath();
  const geo = new THREE.ExtrudeGeometry(sh, { depth: 0.012, bevelEnabled: false, curveSegments: 1 }); geo.rotateX(-Math.PI / 2);
  const g = new THREE.Group(); const m = new THREE.Mesh(geo); m.position.y = y; g.add(m); g.updateMatrixWorld(true); return g;
}
const table = () => { const g = new THREE.Group(); const m = new THREE.Mesh(new THREE.BoxGeometry(1, 0.75, 1)); m.position.set(-0.5, 0.375, 0); g.add(m); g.updateMatrixWorld(true); return g; };

describe("soft bodies", () => {
  it("a pizza slice on a table edge: the soft tip droops, the painted-stiff crust stays flat", async () => {
    const pz = slice(0.755); const geo = (pz.children[0] as THREE.Mesh).geometry; const pos = geo.getAttribute("position");
    const paint = new Uint8Array(pos.count).fill(255); for (let i = 0; i < pos.count; i++) if (pos.getX(i) < -0.1) paint[i] = 240; // crust: stiff
    const nodes: Record<string, THREE.Group> = { pizza: pz, table: table() };
    const sc = scene([model("table"), model("pizza", { softBody: { enabled: true, kind: "surface", start: 0, massKg: 0.15, stiffness: 0.12, damping: 0.3, volume: 0.5, friction: 0.8, memory: 0, jiggle: 0, resolution: 14, paint: { stiffness: { "0": encodePaint(paint) } } } })], 1.5);
    const graph: SimGraph = { update: () => undefined, modelRootOf: (id) => nodes[id] ?? null, objectNode: (id) => nodes[id] ?? null };
    const bake = (await simulate(sc, graph, { isCancelled: () => false, onProgress: () => undefined, yieldNow: async () => undefined }))!;
    const tr = bake.softs.get("pizza")!; const last = (bake.count - 1) * tr.n * 3;
    // Rest positions to find the tip and crust nodes.
    const x0 = Array.from({ length: tr.n }, (_, i) => [tr.data[i * 3]!, tr.data[i * 3 + 1]!]);
    const ys = (pick: (x: number) => boolean) => x0.map(([x], i) => (pick(x!) ? tr.data[last + i * 3 + 1]! : NaN)).filter((v) => !Number.isNaN(v));
    const tip = ys((x) => x > 0.08), crust = ys((x) => x < -0.12);
    const tipDrop = 0.755 - Math.min(...tip); const crustSpread = Math.max(...crust) - Math.min(...crust);
    expect(tipDrop).toBeGreaterThan(0.02);
    expect(crustSpread).toBeLessThan(0.02);
    expect(Math.min(...crust)).toBeGreaterThan(0.74); // still on the table
  }, 60000);

  it("solid: a dropped jelly ball squashes and springs back; with memory it keeps the dent", () => {
    const run = (memory: number) => {
      const g = new THREE.Group(); const m = new THREE.Mesh(new THREE.SphereGeometry(0.1, 16, 12)); m.position.y = 0.2; g.add(m);
      const L = buildLattice(g, { kind: "solid", massKg: 1, stiffness: 0.2, damping: 0.2, volume: 0.9, friction: 0.6, memory, jiggle: 0, resolution: 7 }, {})!;
      setVelocity(L, new THREE.Vector3(0, -3, 0), new THREE.Vector3());
      const h = () => { let lo = Infinity, hi = -Infinity; for (let i = 0; i < L.n; i++) { lo = Math.min(lo, L.x[i * 3 + 1]!); hi = Math.max(hi, L.x[i * 3 + 1]!); } return hi - lo; };
      let minH = Infinity; for (let i = 0; i < 360; i++) { stepSoft([L], { gravity: new THREE.Vector3(0, -9.81, 0), groundY: 0, rapier: null }, 1 / 240); minH = Math.min(minH, h()); }
      return { minH, end: h() };
    };
    const soft = run(0), clay = run(0.9);
    expect(soft.minH).toBeLessThan(0.18); expect(soft.end).toBeGreaterThan(0.19);
    expect(clay.end).toBeLessThan(soft.end - 0.015);
  }, 60000);
});
