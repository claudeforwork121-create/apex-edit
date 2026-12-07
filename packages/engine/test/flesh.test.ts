import { describe, expect, it } from "vitest";
import * as THREE from "three";
import type { ModelObject, Scene3D } from "@apex/contract";
import { simulate, type SimGraph } from "../src/scene/physics/simulate";

const F = 705_600_000;
const z = <T,>(value: T) => ({ value });
const tr = { position: z<[number, number, number]>([0, 0, 0]), rotation: z<[number, number, number]>([0, 0, 0]), scale: z<[number, number, number]>([1, 1, 1]) };
const model = (id: string, extra: Partial<ModelObject> = {}): ModelObject => ({ id, name: id, kind: "model", mediaId: id, transform: tr, visible: z(true), locked: false, materials: [], castShadow: true, receiveShadow: true, poses: {}, ...extra });

/** A "character": a skinned head (sphere on the Head bone) and an arm (cylinder on UpperArm/ForeArm). */
function character() {
  const root = new THREE.Group();
  const hips = new THREE.Bone(); hips.name = "Hips"; hips.position.set(0, 1, 0); root.add(hips);
  const head = new THREE.Bone(); head.name = "Head"; head.position.set(0, 0.6, 0); hips.add(head);
  const arm = new THREE.Bone(); arm.name = "RightArm"; arm.position.set(-0.2, 0.4, 0); hips.add(arm);
  const fore = new THREE.Bone(); fore.name = "RightForeArm"; fore.position.set(-0.3, 0, 0); arm.add(fore);
  const end = new THREE.Bone(); end.name = "RightHand"; end.position.set(-0.28, 0, 0); fore.add(end);
  root.updateMatrixWorld(true);
  const bones = [hips, head, arm, fore, end]; const skel = new THREE.Skeleton(bones);
  const skin = (geo: THREE.BufferGeometry, pick: (p: THREE.Vector3) => number) => {
    const pos = geo.getAttribute("position"); const si = new Uint16Array(pos.count * 4), sw = new Float32Array(pos.count * 4);
    for (let i = 0; i < pos.count; i++) { si[i * 4] = pick(new THREE.Vector3().fromBufferAttribute(pos, i)); sw[i * 4] = 1; }
    geo.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(si, 4)); geo.setAttribute("skinWeight", new THREE.Float32BufferAttribute(sw, 4));
    const m = new THREE.SkinnedMesh(geo, new THREE.MeshBasicMaterial()); root.add(m); m.bind(skel); return m;
  };
  const hg = new THREE.SphereGeometry(0.1, 32, 24); hg.translate(0, 1.6, 0); skin(hg, () => 1);
  const ag = new THREE.CylinderGeometry(0.05, 0.05, 0.58, 16, 12); ag.rotateZ(Math.PI / 2); ag.translate(-0.49, 1.4, 0); skin(ag, (p) => (p.x > -0.5 ? 2 : 3));
  root.updateMatrixWorld(true);
  return { root, arm, fore };
}

const scene = (objects: ModelObject[], seconds: number) => ({
  id: "s", name: "S", duration: seconds * F, unitScale: 1, objects,
  environment: { background: { type: "color", color: [0, 0, 0, 1] }, ambient: z([1, 1, 1, 1]), groundPlane: { enabled: true, shadowOnly: true, height: 0 } },
  render: {}, physics: { gravity: [0, -9.81, 0], events: [] },
}) as unknown as Scene3D;

describe("soft flesh", () => {
  it("a fist dents the face and the face springs back within 1 mm", async () => {
    const ch = character();
    const fist = new THREE.Group(); fist.add(new THREE.Mesh(new THREE.SphereGeometry(0.045, 16, 12)));
    // The fist comes in from the front, sinks 2 cm into the face at 0.3–0.4 s, and pulls away by 0.55 s.
    const fistZ = (t: number) => { const s = t / F; const touch = 0.1 + 0.045; return s < 0.2 ? 0.5 : s < 0.3 ? 0.5 - (0.5 - (touch - 0.02)) * (s - 0.2) / 0.1 : s < 0.4 ? touch - 0.02 : s < 0.55 ? (touch - 0.02) + (0.5 - touch + 0.02) * (s - 0.4) / 0.15 : 0.5; };
    const nodes: Record<string, THREE.Object3D> = { guy: ch.root, fist };
    const graph: SimGraph = { update: (t) => { fist.position.set(0, 1.6, fistZ(t)); fist.updateMatrixWorld(true); }, modelRootOf: (id) => nodes[id] ?? null, objectNode: (id) => nodes[id] ?? null };
    graph.update(0);
    const sc = scene([model("guy", { flesh: { enabled: true, stiffness: 0.35, jiggle: 0.2, depth: 0.03 } }), model("fist", { rigidBody: { type: "kinematic", shape: "sphere", massKg: 1, friction: 0.5, restitution: 0, start: 0 } })], 1.4);
    const bake = (await simulate(sc, graph, { isCancelled: () => false, onProgress: () => undefined, yieldNow: async () => undefined }))!;
    const tr = bake.flesh.get("guy")!;
    const at = (s: number) => { const k = Math.round(s * bake.rate); let worst = 0; for (let i = 0; i < tr.n; i++) worst = Math.min(worst, tr.data[k * tr.n * 3 + i * 3 + 2]!); return worst; };
    const dent = Math.min(at(0.33), at(0.36), at(0.39));
    expect(dent).toBeLessThan(-0.008); // pushed in by more than 8 mm
    let after = 0; const k = Math.round(1.3 * bake.rate); for (let j = 0; j < tr.n * 3; j++) after = Math.max(after, Math.abs(tr.data[k * tr.n * 3 + j]!));
    expect(after).toBeLessThan(0.001); // back to the skin's own shape
  }, 60000);

  it("an arm that swings and stops keeps wobbling, then settles", async () => {
    const ch = character();
    const nodes: Record<string, THREE.Object3D> = { guy: ch.root };
    const ang = (s: number) => (s < 0.3 ? 0 : s < 0.38 ? (s - 0.3) / 0.08 * 1.1 : 1.1);
    const graph: SimGraph = { update: (t) => { ch.arm.rotation.set(0, 0, ang(t / F)); ch.root.updateMatrixWorld(true); }, modelRootOf: (id) => nodes[id] ?? null, objectNode: (id) => nodes[id] ?? null };
    graph.update(0);
    const sc = scene([model("guy", { flesh: { enabled: true, stiffness: 0.2, jiggle: 0.8, depth: 0.03 } })], 2.5);
    const bake = (await simulate(sc, graph, { isCancelled: () => false, onProgress: () => undefined, yieldNow: async () => undefined }))!;
    const tr = bake.flesh.get("guy")!;
    const amp = (a: number, b: number) => { let m = 0; for (let k = Math.round(a * bake.rate); k <= Math.round(b * bake.rate); k++) for (let j = 0; j < tr.n * 3; j++) m = Math.max(m, Math.abs(tr.data[k * tr.n * 3 + j]!)); return m; };
    expect(amp(0.4, 0.7)).toBeGreaterThan(0.003); // wobbling after the stop
    expect(amp(2.2, 2.4)).toBeLessThan(0.0005); // settled
  }, 60000);

  it("on a ragdoll: the flesh rides the falling body and wobbles when it lands", async () => {
    // A Mixamo-named skeleton with a skinned head, limp from the start.
    const world: Record<string, [string | null, number, number, number]> = {
      "mixamorig:Hips": [null, 0, 1.0, 0], "mixamorig:Spine": ["mixamorig:Hips", 0, 1.1, 0], "mixamorig:Spine1": ["mixamorig:Spine", 0, 1.22, 0], "mixamorig:Spine2": ["mixamorig:Spine1", 0, 1.34, 0],
      "mixamorig:Neck": ["mixamorig:Spine2", 0, 1.5, 0], "mixamorig:Head": ["mixamorig:Neck", 0, 1.6, 0], "mixamorig:HeadTop_End": ["mixamorig:Head", 0, 1.8, 0],
      "mixamorig:LeftShoulder": ["mixamorig:Spine2", 0.06, 1.45, 0], "mixamorig:LeftArm": ["mixamorig:LeftShoulder", 0.18, 1.45, 0], "mixamorig:LeftForeArm": ["mixamorig:LeftArm", 0.2, 1.17, 0], "mixamorig:LeftHand": ["mixamorig:LeftForeArm", 0.21, 0.93, 0.02],
      "mixamorig:RightShoulder": ["mixamorig:Spine2", -0.06, 1.45, 0], "mixamorig:RightArm": ["mixamorig:RightShoulder", -0.18, 1.45, 0], "mixamorig:RightForeArm": ["mixamorig:RightArm", -0.2, 1.17, 0], "mixamorig:RightHand": ["mixamorig:RightForeArm", -0.21, 0.93, 0.02],
      "mixamorig:LeftUpLeg": ["mixamorig:Hips", 0.1, 0.95, 0], "mixamorig:LeftLeg": ["mixamorig:LeftUpLeg", 0.1, 0.52, 0.01], "mixamorig:LeftFoot": ["mixamorig:LeftLeg", 0.1, 0.09, 0], "mixamorig:LeftToeBase": ["mixamorig:LeftFoot", 0.1, 0.02, 0.13],
      "mixamorig:RightUpLeg": ["mixamorig:Hips", -0.1, 0.95, 0], "mixamorig:RightLeg": ["mixamorig:RightUpLeg", -0.1, 0.52, 0.01], "mixamorig:RightFoot": ["mixamorig:RightLeg", -0.1, 0.09, 0], "mixamorig:RightToeBase": ["mixamorig:RightFoot", -0.1, 0.02, 0.13],
    };
    const root = new THREE.Group(); const made = new Map<string, THREE.Bone>();
    for (const [name, [parent, x, y, zz]] of Object.entries(world)) { const b = new THREE.Bone(); b.name = name; const pw = parent ? world[parent]! : null; b.position.set(x - (pw ? pw[1] : 0), y - (pw ? pw[2] : 0), zz - (pw ? pw[3] : 0)); (parent ? made.get(parent)! : root).add(b); made.set(name, b); }
    root.updateMatrixWorld(true);
    const bones = [...made.values()]; const skel = new THREE.Skeleton(bones); const hi = bones.indexOf(made.get("mixamorig:Head")!);
    const geo = new THREE.SphereGeometry(0.1, 24, 16); geo.translate(0, 1.7, 0); const pos = geo.getAttribute("position");
    const si = new Uint16Array(pos.count * 4), sw = new Float32Array(pos.count * 4); for (let i = 0; i < pos.count; i++) { si[i * 4] = hi; sw[i * 4] = 1; }
    geo.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(si, 4)); geo.setAttribute("skinWeight", new THREE.Float32BufferAttribute(sw, 4));
    const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshBasicMaterial()); root.add(mesh); mesh.bind(skel); root.updateMatrixWorld(true);
    const node = new THREE.Group(); node.add(root);
    const graph: SimGraph = { update: () => undefined, modelRootOf: () => root, objectNode: () => node };
    const guy = model("guy", { ragdoll: { enabled: true, start: 0, massKg: 80, behaviour: "relax", strength: z(1), selfCollision: false, friction: 0.8, events: [] }, flesh: { enabled: true, stiffness: 0.2, jiggle: 0.8, depth: 0.03 } });
    const bake = (await simulate(scene([guy], 3), graph, { isCancelled: () => false, onProgress: () => undefined, yieldNow: async () => undefined }))!;
    expect(bake.warnings).toEqual([]);
    const tr = bake.flesh.get("guy")!;
    let peak = 0; for (let k = 0; k < bake.count; k++) for (let j = 0; j < tr.n * 3; j++) peak = Math.max(peak, Math.abs(tr.data[k * tr.n * 3 + j]!));
    expect(peak).toBeGreaterThan(0.002); // the fall and the landing shake it (an animation-anchored head here would never move)
    expect(peak).toBeLessThanOrEqual(0.0301);
  }, 60000);
});
