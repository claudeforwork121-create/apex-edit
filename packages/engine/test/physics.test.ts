import { describe, expect, it } from "vitest";
import * as THREE from "three";
import type { ModelObject, RagdollPhysics, Scene3D, ScenePhysicsEvent } from "@apex/contract";
import { mapHumanoid } from "../src/scene/physics/humanoid";
import { simulate, twoBoneIK, type PhysicsBake, type SimGraph } from "../src/scene/physics/simulate";

const F = 705_600_000;
const z = <T,>(value: T) => ({ value });

/** A Mixamo-named standing skeleton (metres, facing +Z, character's left = +X). */
function skeleton(): THREE.Object3D {
  const world: Record<string, [string | null, number, number, number]> = {
    "mixamorig:Hips": [null, 0, 1.0, 0], "mixamorig:Spine": ["mixamorig:Hips", 0, 1.1, 0], "mixamorig:Spine1": ["mixamorig:Spine", 0, 1.22, 0],
    "mixamorig:Spine2": ["mixamorig:Spine1", 0, 1.34, 0], "mixamorig:Neck": ["mixamorig:Spine2", 0, 1.5, 0], "mixamorig:Head": ["mixamorig:Neck", 0, 1.6, 0],
    "mixamorig:LeftShoulder": ["mixamorig:Spine2", 0.06, 1.45, 0], "mixamorig:LeftArm": ["mixamorig:LeftShoulder", 0.18, 1.45, 0],
    "mixamorig:LeftForeArm": ["mixamorig:LeftArm", 0.2, 1.17, 0], "mixamorig:LeftHand": ["mixamorig:LeftForeArm", 0.21, 0.93, 0.02],
    "mixamorig:RightShoulder": ["mixamorig:Spine2", -0.06, 1.45, 0], "mixamorig:RightArm": ["mixamorig:RightShoulder", -0.18, 1.45, 0],
    "mixamorig:RightForeArm": ["mixamorig:RightArm", -0.2, 1.17, 0], "mixamorig:RightHand": ["mixamorig:RightForeArm", -0.21, 0.93, 0.02],
    "mixamorig:LeftUpLeg": ["mixamorig:Hips", 0.1, 0.95, 0], "mixamorig:LeftLeg": ["mixamorig:LeftUpLeg", 0.1, 0.52, 0.01],
    "mixamorig:LeftFoot": ["mixamorig:LeftLeg", 0.1, 0.09, 0], "mixamorig:LeftToeBase": ["mixamorig:LeftFoot", 0.1, 0.02, 0.13],
    "mixamorig:RightUpLeg": ["mixamorig:Hips", -0.1, 0.95, 0], "mixamorig:RightLeg": ["mixamorig:RightUpLeg", -0.1, 0.52, 0.01],
    "mixamorig:RightFoot": ["mixamorig:RightLeg", -0.1, 0.09, 0], "mixamorig:RightToeBase": ["mixamorig:RightFoot", -0.1, 0.02, 0.13],
  };
  const root = new THREE.Group();
  const made = new Map<string, THREE.Bone>();
  for (const [name, [parent, x, y, zz]] of Object.entries(world)) {
    const b = new THREE.Bone();
    b.name = name;
    const pw = parent ? world[parent]! : null;
    b.position.set(x - (pw ? pw[1] : 0), y - (pw ? pw[2] : 0), zz - (pw ? pw[3] : 0));
    (parent ? made.get(parent)! : root).add(b);
    made.set(name, b);
  }
  root.updateMatrixWorld(true);
  return root;
}

function setup(ragdoll: Partial<RagdollPhysics>, events: ScenePhysicsEvent[], seconds = 4): { scene: Scene3D; graph: SimGraph; root: THREE.Object3D } {
  const root = skeleton();
  const node = new THREE.Group();
  node.add(root);
  const tr = { position: z<[number, number, number]>([0, 0, 0]), rotation: z<[number, number, number]>([0, 0, 0]), scale: z<[number, number, number]>([1, 1, 1]) };
  const model: ModelObject = {
    id: "soldier", name: "Soldier", kind: "model", mediaId: "m", transform: tr, visible: z(true), locked: false, materials: [], castShadow: true, receiveShadow: true, poses: {},
    ragdoll: { enabled: true, start: 0, massKg: 80, behaviour: "animated", strength: z(1), selfCollision: false, friction: 0.8, events: [], ...ragdoll },
  };
  const scene = {
    id: "s", name: "S", objects: [model], duration: seconds * F, unitScale: 1,
    environment: { background: { type: "color", color: [0, 0, 0, 1] }, ambient: z([1, 1, 1, 1]), groundPlane: { enabled: true, shadowOnly: true, height: 0 } },
    render: { toneMapping: "aces", exposure: z(0), shadows: "off", ambientOcclusion: false, bloom: { enabled: false, strength: 0, threshold: 1 }, antialias: "fxaa" },
    physics: { gravity: [0, -9.81, 0], events },
  } as unknown as Scene3D;
  const graph: SimGraph = { update: () => undefined, modelRootOf: () => root, objectNode: () => node };
  return { scene, graph, root };
}

const run = (scene: Scene3D, graph: SimGraph) => simulate(scene, graph, { isCancelled: () => false, onProgress: () => undefined, yieldNow: async () => undefined });

/** World position of a segment at a bake sample. */
function seg(b: PhysicsBake, name: string, k: number): THREE.Vector3 {
  const tr = b.ragdolls.get("soldier")!;
  const j = tr.segments.indexOf(name as never);
  const o = (k * tr.segments.length + j) * 7;
  return new THREE.Vector3(tr.data[o], tr.data[o + 1], tr.data[o + 2]);
}

it.skipIf(!process.env.PHYS_DEBUG)("debug trace", async () => {
  const G = globalThis as Record<string, unknown>;
  G.__physTrace = (x: string) => console.log("T " + x);
  for (const beh of ["relax"] as const) {
    const hit: ScenePhysicsEvent = { id: "e", time: 0.3 * F, kind: "impulse", objectId: "soldier", bone: "mixamorig:Spine2", direction: [0, 0, -1], magnitude: 120 };
    const { scene, graph } = process.env.PHYS_DEBUG!.includes("stumble") ? setup({ behaviour: "animated" }, [hit], 6) : setup({ behaviour: beh }, [], 2);
    const b = (await run(scene, graph))!;
    const rows = [];
    for (let k = 0; k < b.count; k += 15) rows.push(`${(k / 120).toFixed(2)}s pelvis ${seg(b, "pelvis", k).toArray().map((x) => x.toFixed(2))} head ${seg(b, "head", k).toArray().map((x) => x.toFixed(2))} footL ${seg(b, "footL", k).toArray().map((x) => x.toFixed(2))} footR ${seg(b, "footR", k).toArray().map((x) => x.toFixed(2))}`);
    console.log(beh + "\n" + rows.join("\n"));
  }
}, 60_000);

describe("humanoid rig mapping", () => {
  it("maps Mixamo, Unreal and Biped names", () => {
    const names: string[] = [];
    skeleton().traverse((o) => { if (o.name) names.push(o.name); });
    expect(mapHumanoid(names)).toMatchObject({ hips: "mixamorig:Hips", spine: "mixamorig:Spine", chest: "mixamorig:Spine2", thighL: "mixamorig:LeftUpLeg", shinR: "mixamorig:RightLeg", foreArmL: "mixamorig:LeftForeArm" });
    const ue = ["pelvis", "spine_01", "spine_02", "spine_03", "neck_01", "head", "upperarm_l", "lowerarm_l", "hand_l", "upperarm_r", "lowerarm_r", "hand_r", "thigh_l", "calf_l", "foot_l", "ball_l", "thigh_r", "calf_r", "foot_r", "ball_r"];
    expect(mapHumanoid(ue)).toMatchObject({ hips: "pelvis", chest: "spine_03", shinL: "calf_l", toeR: "ball_r" });
    const biped = ["Bip01 Pelvis", "Bip01 Spine", "Bip01 Spine1", "Bip01 Neck", "Bip01 Head", "Bip01 L UpperArm", "Bip01 L Forearm", "Bip01 L Hand", "Bip01 R UpperArm", "Bip01 R Forearm", "Bip01 R Hand", "Bip01 L Thigh", "Bip01 L Calf", "Bip01 L Foot", "Bip01 R Thigh", "Bip01 R Calf", "Bip01 R Foot"];
    expect(mapHumanoid(biped)).toMatchObject({ hips: "Bip01 Pelvis", upperArmL: "Bip01 L UpperArm", shinR: "Bip01 R Calf" });
    expect(mapHumanoid(["Cube", "Light"])).toBeNull();
  });

  it("two-bone IK reaches the target with the knee toward the pole", () => {
    const hip = new THREE.Vector3(0, 1, 0), target = new THREE.Vector3(0, 0.3, 0.3);
    const { upper, lower } = twoBoneIK(hip, target, 0.45, 0.45, new THREE.Vector3(0, 0, 1));
    const end = hip.clone().addScaledVector(upper, 0.45).addScaledVector(lower, 0.45);
    expect(end.distanceTo(target)).toBeLessThan(1e-6);
    expect(upper.z).toBeGreaterThan(lower.z); // knee forward of the line
  });
});

describe("ragdoll simulation", () => {
  it("relaxed ragdoll collapses to the ground and settles", async () => {
    const { scene, graph } = setup({ behaviour: "relax" }, [], 3);
    const b = (await run(scene, graph))!;
    expect(b.count).toBe(3 * 120 + 1);
    const pelvis = seg(b, "pelvis", b.count - 1);
    expect(pelvis.y).toBeLessThan(0.3);
    expect(pelvis.y).toBeGreaterThan(0.02);
    const before = seg(b, "pelvis", b.count - 13);
    expect(before.distanceTo(pelvis)).toBeLessThan(0.02); // at rest
    for (const v of b.ragdolls.get("soldier")!.data) expect(Number.isFinite(v)).toBe(true);
  }, 30_000);

  it("animated ragdoll keeps standing without hits", async () => {
    const { scene, graph } = setup({ behaviour: "animated" }, [], 2);
    const b = (await run(scene, graph))!;
    expect(seg(b, "pelvis", b.count - 1).y).toBeGreaterThan(0.85);
    expect(seg(b, "head", b.count - 1).y).toBeGreaterThan(1.45);
  }, 30_000);

  it("a non-lethal hit makes it stumble with catch steps, then collapse and writhe", async () => {
    const hit: ScenePhysicsEvent = { id: "e", time: 0.3 * F, kind: "impulse", objectId: "soldier", bone: "mixamorig:Spine2", direction: [0, 0, -1], magnitude: 120 };
    const { scene, graph } = setup({ behaviour: "animated" }, [hit], 6);
    const b = (await run(scene, graph))!;
    const k0 = Math.round(0.3 * 120);
    // Feet move: it steps instead of toppling stiffly.
    let maxStep = 0;
    for (const f of ["footL", "footR"]) {
      const a = seg(b, f, k0), far = [k0 + 30, k0 + 60, k0 + 90].map((k) => seg(b, f, k).clone().setY(0).distanceTo(a.clone().setY(0)));
      maxStep = Math.max(maxStep, ...far);
    }
    expect(maxStep).toBeGreaterThan(0.15);
    // Still upright shortly after the hit (it fights to stay on its feet)...
    expect(seg(b, "pelvis", k0 + 24).y).toBeGreaterThan(0.6);
    // ...and on the ground by the end.
    expect(seg(b, "pelvis", b.count - 1).y).toBeLessThan(0.4);
    // It keeps moving on the ground (writhing), not frozen.
    const late = [b.count - 240, b.count - 120].map((k) => seg(b, "footL", k));
    expect(late[0]!.distanceTo(late[1]!)).toBeGreaterThan(0.005);
  }, 60_000);

  it("is deterministic", async () => {
    const hit: ScenePhysicsEvent = { id: "e", time: 0.2 * F, kind: "impulse", objectId: "soldier", direction: [1, 0, 0], magnitude: 90 };
    const a = setup({ behaviour: "animated" }, [hit], 2), b = setup({ behaviour: "animated" }, [hit], 2);
    const ra = (await run(a.scene, a.graph))!, rb = (await run(b.scene, b.graph))!;
    expect(Array.from(ra.ragdolls.get("soldier")!.data)).toEqual(Array.from(rb.ragdolls.get("soldier")!.data));
  }, 60_000);

  it("a lethal hit goes limp at once", async () => {
    const hit: ScenePhysicsEvent = { id: "e", time: 0.2 * F, kind: "impulse", objectId: "soldier", bone: "mixamorig:Head", direction: [0, 0, -1], magnitude: 60, lethal: true };
    const { scene, graph } = setup({ behaviour: "animated" }, [hit], 3);
    const b = (await run(scene, graph))!;
    expect(seg(b, "pelvis", b.count - 1).y).toBeLessThan(0.3);
  }, 30_000);

});

/** Segment pairs that are jointed; used to check a launched body stays in one piece. */
const JOINED: [string, string][] = [["pelvis", "abdomen"], ["chest", "head"], ["thighL", "shinL"], ["upperArmR", "foreArmR"]];
function intact(b: PhysicsBake): boolean {
  const tr = b.ragdolls.get("soldier")!;
  for (let k = 0; k < b.count; k += 6) for (const [a, c] of JOINED) {
    if (!tr.segments.includes(a as never) || !tr.segments.includes(c as never)) continue;
    if (seg(b, a, k).distanceTo(seg(b, c, k)) > 0.9) return false;
  }
  return true;
}
function peak(b: PhysicsBake, name = "pelvis"): number {
  let m = -Infinity;
  for (let k = 0; k < b.count; k++) m = Math.max(m, seg(b, name, k).y);
  return m;
}

function withCrate(ragdoll: Partial<RagdollPhysics>, opt: { impactScale?: number; speed: number }, seconds: number) {
  const base = setup(ragdoll, [], seconds);
  const crateRoot = new THREE.Group();
  crateRoot.add(new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), new THREE.MeshBasicMaterial()));
  const crateNode = new THREE.Group();
  crateNode.position.set(0, 1.1, 2.5);
  crateNode.add(crateRoot);
  crateNode.updateMatrixWorld(true);
  const z = <T,>(v: T) => ({ value: v });
  const crate = {
    id: "crate", name: "Crate", kind: "model", mediaId: "c", visible: z(true), locked: false, materials: [], castShadow: true, receiveShadow: true, poses: {},
    transform: { position: z([0, 1.1, 2.5]), rotation: z([0, 0, 0]), scale: z([1, 1, 1]) },
    rigidBody: { type: "dynamic", shape: "box", massKg: 6, friction: 0.5, restitution: 0.2, start: 0, ...(opt.impactScale ? { impactScale: opt.impactScale } : {}) },
  };
  base.scene.objects.push(crate as never);
  // Throw it at the chest: impulse = mass × speed, slightly upward against gravity on the way.
  (base.scene.physics!.events as ScenePhysicsEvent[]).push({ id: "throw", time: 0.05 * F, kind: "impulse", objectId: "crate", direction: [0, 0.04, -1], magnitude: 6 * opt.speed });
  const graph: SimGraph = { update: () => undefined, modelRootOf: (id) => (id === "crate" ? crateRoot : base.root), objectNode: (id) => (id === "crate" ? crateNode : base.graph.objectNode(id)) };
  return { scene: base.scene, graph };
}

describe("cartoon ragdolls", () => {
  it("impactScale launches the whole body, flailing, in one piece", async () => {
    const hit: ScenePhysicsEvent = { id: "e", time: 0.2 * F, kind: "impulse", objectId: "soldier", bone: "mixamorig:Spine2", direction: [0, 0, -1], magnitude: 120, upward: 0.5, spin: 1 };
    const { scene, graph } = setup({ behaviour: "animated", impactScale: 15 }, [hit], 6);
    const b = (await run(scene, graph))!;
    expect(peak(b)).toBeGreaterThan(4);
    expect(intact(b)).toBe(true);
    for (const v of b.ragdolls.get("soldier")!.data) expect(Number.isFinite(v)).toBe(true);
    expect(seg(b, "pelvis", b.count - 1).y).toBeLessThan(0.5); // comes back down
  }, 60_000);

  it("a big enough impactScale sends it into orbit", async () => {
    const hit: ScenePhysicsEvent = { id: "e", time: 0.2 * F, kind: "impulse", objectId: "soldier", direction: [0.2, 0, -1], magnitude: 120, upward: 0.8, spin: 2 };
    const { scene, graph } = setup({ behaviour: "animated", impactScale: 3000 }, [hit], 3);
    const b = (await run(scene, graph))!;
    expect(seg(b, "pelvis", b.count - 1).y).toBeGreaterThan(1000);
    expect(intact(b)).toBe(true);
    for (const v of b.ragdolls.get("soldier")!.data) expect(Number.isFinite(v)).toBe(true);
  }, 60_000);

  it("a thrown object knocks over a character that is still animating", async () => {
    const { scene, graph } = withCrate({ behaviour: "animated", start: 30 * F }, { speed: 14 }, 4);
    const b = (await run(scene, graph))!;
    expect(b.ragdolls.get("soldier")!.start).toBeLessThan(30 * F);
    expect(seg(b, "head", b.count - 1).y).toBeLessThan(1.2);
    expect(peak(b)).toBeLessThan(1.6); // realistic: no launch
  }, 60_000);

  it("an object with impactScale launches what it hits", async () => {
    const { scene, graph } = withCrate({ behaviour: "animated" }, { speed: 14, impactScale: 25 }, 4);
    const b = (await run(scene, graph))!;
    const far = seg(b, "pelvis", b.count - 1).clone().setY(0).length();
    expect(far).toBeGreaterThan(15); // knocked tens of metres
    expect(intact(b)).toBe(true);
  }, 60_000);
});
