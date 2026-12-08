import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { Skeleton, aimOf, solve } from "../src/renderer/model/body-motion";
import { ACTIONS, actionPoses, applyAction } from "../src/renderer/model/actions";

function mixamo() {
  const b: { name: string; parent?: string; pos: [number, number, number]; rot: [number, number, number, number] }[] = [];
  const add = (name: string, parent: string | undefined, pos: [number, number, number]) => b.push({ name: `mixamorig${name}`, ...(parent ? { parent: `mixamorig${parent}` } : {}), pos, rot: [0, 0, 0, 1] });
  add("Hips", undefined, [0, 100, 0]); add("Spine", "Hips", [0, 10, 0]); add("Spine1", "Spine", [0, 12, 0]); add("Spine2", "Spine1", [0, 12, 0]); add("Neck", "Spine2", [0, 15, 0]); add("Head", "Neck", [0, 10, 0]); add("HeadTop_End", "Head", [0, 18, 0]);
  for (const [s, x] of [["Left", 1], ["Right", -1]] as const) {
    add(`${s}UpLeg`, "Hips", [9 * x, -5, 0]); add(`${s}Leg`, `${s}UpLeg`, [0, -45, 0]); add(`${s}Foot`, `${s}Leg`, [0, -42, 0]); add(`${s}ToeBase`, `${s}Foot`, [0, -6, 12]); add(`${s}Toe_End`, `${s}ToeBase`, [0, 0, 6]);
    add(`${s}Shoulder`, "Spine2", [6 * x, 10, 0]); add(`${s}Arm`, `${s}Shoulder`, [12 * x, 0, 0]); add(`${s}ForeArm`, `${s}Arm`, [28 * x, 0, 0]); add(`${s}Hand`, `${s}ForeArm`, [26 * x, 0, 0]); add(`${s}HandMiddle1`, `${s}Hand`, [9 * x, 0, 0]);
  }
  return b;
}
const v = (x: number, y: number, z: number) => ({ value: [x, y, z], keyframes: [] as any[] });
const model = (): any => ({ kind: "model", poses: {}, morphs: {}, transform: { position: v(0, 0, 0), rotation: v(0, 0, 0), scale: v(1, 1, 1) } });

describe("ready-made actions", () => {
  it("has about 60 actions with unique ids", () => {
    expect(ACTIONS.length).toBeGreaterThanOrEqual(60);
    expect(new Set(ACTIONS.map((a) => a.id)).size).toBe(ACTIONS.length);
  });

  for (const a of ACTIONS) it(`${a.id}: keys cleanly, knees bend the right way, nothing below the floor`, () => {
    const o = model(); const n = applyAction(o, mixamo(), a.id, 0);
    expect(typeof n === "number" && n > 10).toBe(true);
    for (const p of Object.values<any>(o.poses)) for (const k of [...(p.rotation?.keyframes ?? []), ...(p.position?.keyframes ?? [])]) expect(k.v.every(Number.isFinite)).toBe(true);
    const sk = new Skeleton(mixamo());
    for (const x of [0.5, 1, 1.6]) for (const [, spec] of actionPoses(a, x)) {
      const sol = solve(sk, aimOf(sk, spec)); const J = (n: string) => sol.joints.get(`mixamorig${n}`)!;
      const low = Math.min(...[...sol.joints.values()].map((p) => p.y));
      expect(low).toBeGreaterThan(-3); // cm: nothing sinks into the floor
      for (const s of ["Left", "Right"]) {
        const t = J(`${s}Leg`).clone().sub(J(`${s}UpLeg`)).normalize(), sh = J(`${s}Foot`).clone().sub(J(`${s}Leg`)).normalize();
        expect(new THREE.Vector3().crossVectors(t, sh).x).toBeGreaterThan(-0.2); // no knee hyperextension
      }
    }
  });

  it("walk moves forward, In place stays put, speed and repeats retime", () => {
    const o = model(); applyAction(o, mixamo(), "walk", 0, { repeat: 2 });
    const ks = o.transform.position.keyframes; expect(ks.at(-1).v[2]).toBeCloseTo(2.9, 1);
    const p = model(); applyAction(p, mixamo(), "walk", 0, { inPlace: true }); expect(p.transform.position.keyframes.length).toBe(0);
    const f = model(); applyAction(f, mixamo(), "walk", 0, { speed: 2 }); const g = model(); applyAction(g, mixamo(), "walk", 0);
    const last = (m: any) => Math.max(...m.poses.mixamorigHips.rotation.keyframes.map((k: any) => k.t));
    expect(last(f)).toBeCloseTo(last(g) / 2, -2);
  });

  it("turn around ends facing the other way", () => {
    const o = model(); applyAction(o, mixamo(), "turnAround", 0);
    expect(o.transform.rotation.keyframes.at(-1).v[1]).toBeCloseTo(180, 3);
  });
});
