import { describe, expect, it } from "vitest";
import * as THREE from "three";
import type { ModelObject, Scene3D } from "@apex/contract";
import { simulate, type SimGraph } from "../src/scene/physics/simulate";
import { DragContact, snapshotSolid } from "../src/scene/collide";

const F = 705_600_000;
const z = <T,>(value: T) => ({ value });
const tr = (p: [number, number, number]) => ({ position: z(p), rotation: z<[number, number, number]>([0, 0, 0]), scale: z<[number, number, number]>([1, 1, 1]) });

/** A model node holding one box mesh (metres). */
function boxNode(w: number, h: number, d: number, at: [number, number, number]): THREE.Group {
  const n = new THREE.Group(); n.position.set(...at); n.add(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial())); n.updateMatrixWorld(true); return n;
}
const model = (id: string, extra: Partial<ModelObject> = {}): ModelObject => ({
  id, name: id, kind: "model", mediaId: id, transform: tr([0, 0, 0]), visible: z(true), locked: false, materials: [], castShadow: true, receiveShadow: true, poses: {}, ...extra,
});

function dropOnTable(modelsCollide: boolean) {
  const nodes: Record<string, THREE.Group> = { table: boxNode(1, 1, 1, [0, 0.5, 0]), crate: boxNode(0.3, 0.3, 0.3, [0, 2, 0]) };
  const scene = {
    id: "s", name: "S", duration: 2 * F, unitScale: 1,
    objects: [model("table"), model("crate", { rigidBody: { type: "dynamic", shape: "box", massKg: 5, friction: 0.6, restitution: 0, start: 0 } })],
    environment: { background: { type: "color", color: [0, 0, 0, 1] }, ambient: z([1, 1, 1, 1]), groundPlane: { enabled: true, shadowOnly: true, height: 0 } },
    render: {}, physics: { gravity: [0, -9.81, 0], events: [], modelsCollide },
  } as unknown as Scene3D;
  const graph: SimGraph = { update: () => undefined, modelRootOf: (id) => nodes[id] ?? null, objectNode: (id) => nodes[id] ?? null };
  return simulate(scene, graph, { isCancelled: () => false, onProgress: () => undefined, yieldNow: async () => undefined });
}

describe("collisions between models", () => {
  it("a dropped crate lands on a plain (non-physics) model, or falls through it when collisions are off", async () => {
    const on = (await dropOnTable(true))!; const off = (await dropOnTable(false))!;
    const lastY = (b: typeof on) => { const t = b.bodies.get("crate")!; return t.data[(b.count - 1) * 7 + 1]!; };
    expect(lastY(on)).toBeGreaterThan(1.1); expect(lastY(on)).toBeLessThan(1.2);
    expect(lastY(off)).toBeLessThan(0.2);
  });

  it("a dragged model stops at contact, slides along the floor, and Alt-style bypass is just not resolving", () => {
    const scene = new THREE.Scene();
    const wall = boxNode(0.2, 2, 2, [1, 1, 0]); const box = boxNode(0.5, 0.5, 0.5, [0, 0.25, 0]); scene.add(wall, box); scene.updateMatrixWorld(true);
    const self = snapshotSolid("box", box, () => true)!; const other = snapshotSolid("wall", wall, () => true)!;
    const c = new DragContact(self, [other], 0);
    // Push into the wall diagonally and slightly down: x stops at the wall face, z slides, y stays on the floor.
    box.position.set(1.2, 0.1, 0.6); box.updateMatrixWorld(true);
    expect(c.resolve()).toBe(true);
    expect(box.position.x + 0.25).toBeLessThanOrEqual(0.9 + 1e-3); expect(box.position.x + 0.25).toBeGreaterThan(0.88);
    expect(box.position.z).toBeCloseTo(0.6, 3); expect(box.position.y).toBeGreaterThan(0.249);
    // Free moves pass untouched.
    box.position.set(0, 0.5, -0.5); box.updateMatrixWorld(true); expect(c.resolve()).toBe(false); expect(box.position.z).toBe(-0.5);
  });
});
