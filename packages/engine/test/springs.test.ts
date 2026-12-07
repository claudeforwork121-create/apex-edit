import { describe, expect, it } from "vitest";
import * as THREE from "three";
import type { ModelObject, Scene3D } from "@apex/contract";
import { simulate, type SimGraph } from "../src/scene/physics/simulate";
import { findLooseChains } from "../src/scene/physics/springs";

const F = 705_600_000;
const z = <T,>(value: T) => ({ value });
const tr = { position: z<[number, number, number]>([0, 0, 0]), rotation: z<[number, number, number]>([0, 0, 0]), scale: z<[number, number, number]>([1, 1, 1]) };

/** A head (skinned sphere) with a ponytail of four bones sticking straight back from it. */
function rig() {
  const root = new THREE.Group();
  const hips = new THREE.Bone(); hips.name = "Hips"; hips.position.set(0, 1, 0); root.add(hips);
  const head = new THREE.Bone(); head.name = "Head"; head.position.set(0, 0.6, 0); hips.add(head);
  const tail: THREE.Bone[] = []; let parent: THREE.Bone = head;
  for (let i = 0; i < 4; i++) { const b = new THREE.Bone(); b.name = `Ponytail${i + 1}`; b.position.set(0, i === 0 ? 0.02 : 0, i === 0 ? -0.11 : -0.07); parent.add(b); tail.push(b); parent = b; }
  root.updateMatrixWorld(true);
  const skel = new THREE.Skeleton([hips, head, ...tail]);
  const geo = new THREE.SphereGeometry(0.1, 24, 16); geo.translate(0, 1.6, 0);
  const pos = geo.getAttribute("position"); const si = new Uint16Array(pos.count * 4), sw = new Float32Array(pos.count * 4); for (let i = 0; i < pos.count; i++) { si[i * 4] = 1; sw[i * 4] = 1; }
  geo.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(si, 4)); geo.setAttribute("skinWeight", new THREE.Float32BufferAttribute(sw, 4));
  const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshBasicMaterial()); root.add(mesh); mesh.bind(skel);
  root.updateMatrixWorld(true);
  return { root, head, tail };
}

describe("spring chains", () => {
  it("finds loose chains by name", () => { expect(findLooseChains(rig().root)).toEqual(["Ponytail1"]); });

  it("a ponytail droops, swings when the head turns, settles, and never goes into the head", async () => {
    const r = rig(); const nodes: Record<string, THREE.Object3D> = { girl: r.root };
    const yaw = (s: number) => (s < 1 ? 0 : s < 1.1 ? (s - 1) / 0.1 * 1.4 : 1.4);
    const graph: SimGraph = { update: (t) => { r.head.rotation.set(0, yaw(t / F), 0); r.root.updateMatrixWorld(true); }, modelRootOf: (id) => nodes[id] ?? null, objectNode: (id) => nodes[id] ?? null };
    graph.update(0);
    const obj: ModelObject = { id: "girl", name: "girl", kind: "model", mediaId: "g", transform: tr, visible: z(true), locked: false, materials: [], castShadow: true, receiveShadow: true, poses: {}, springs: [{ root: "Ponytail1", enabled: true, stiffness: 0.15, droop: 1, damping: 0.3 }] };
    const sc = { id: "s", name: "S", duration: 3 * F, unitScale: 1, objects: [obj], environment: { background: { type: "color", color: [0, 0, 0, 1] }, ambient: z([1, 1, 1, 1]), groundPlane: { enabled: true, shadowOnly: true, height: 0 } }, render: {}, physics: { gravity: [0, -9.81, 0], events: [] } } as unknown as Scene3D;
    const bake = (await simulate(sc, graph, { isCancelled: () => false, onProgress: () => undefined, yieldNow: async () => undefined }))!;
    const t = bake.springs.get("girl")!;
    const tipAt = (s: number) => { // pose the rig as the bake has it, then read the last joint
      graph.update(Math.round(s * F)); const k = Math.round(s * bake.rate);
      t.bones.forEach((name, j) => { const b = r.root.getObjectByName(name)!; b.quaternion.set(t.data[(k * t.bones.length + j) * 4]!, t.data[(k * t.bones.length + j) * 4 + 1]!, t.data[(k * t.bones.length + j) * 4 + 2]!, t.data[(k * t.bones.length + j) * 4 + 3]!); });
      r.root.updateMatrixWorld(true); return r.tail.map((b) => b.getWorldPosition(new THREE.Vector3()));
    };
    const hang = tipAt(0.95); expect(hang[3]!.y).toBeLessThan(hang[0]!.y - 0.1); // drooped down
    // Never inside the head (centre 1.6, radius 0.1).
    let closest = Infinity; for (let s = 0; s <= 3; s += 0.05) for (const p of tipAt(s).slice(1)) closest = Math.min(closest, p.distanceTo(new THREE.Vector3(0, 1.6, 0)));
    expect(closest).toBeGreaterThan(0.095);
    // The head turned 80° by 1.1 s: the tail lags (its tip hasn't swung round with it yet)…
    const lagged = tipAt(1.15); const headFwd = (p: THREE.Vector3) => Math.atan2(p.x, -p.z);
    expect(Math.abs(headFwd(lagged[3]!) + 1.4)).toBeGreaterThan(0.25); // (turning +1.4 rad about Y swings "behind" to −1.4)
    // …then follows and settles.
    const a = tipAt(2.8), b = tipAt(2.95); expect(a[3]!.distanceTo(b[3]!)).toBeLessThan(0.003);
    expect(Math.abs(headFwd(b[3]!) + 1.4)).toBeLessThan(0.3);
  }, 60000);
});
