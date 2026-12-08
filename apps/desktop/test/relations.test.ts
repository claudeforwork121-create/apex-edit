/**
 * Relation helpers: starting ratios from part sizes and thread sizes, and the direction that
 * makes meshing gears turn opposite ways and a rack move with the pinion's nearest edge.
 */
import { describe, expect, it } from "vitest";
import { quatToAxisAngle, rotateVec, solveAssembly, type AssemblyDoc, type AssemblyMate, type MateConnector, type Vec3 } from "@apex/contract";
import { coarsePitch, labelDiameter, newRelation, pruneRelations, relationMates, sizeAcross, suggestRelation } from "../src/renderer/panels/cad/assembly-model";

const I = { p: [0, 0, 0] as Vec3, q: [0, 0, 0, 1] as [number, number, number, number] };
const conn = (origin: Vec3, z: Vec3 = [0, 0, 1], x: Vec3 = [1, 0, 0], label?: string): MateConnector => ({ origin, z, x, ...(label ? { label } : {}) });
const disc = (r: number) => [{ bbox: { min: [-r, -r, 0] as Vec3, max: [r, r, 5] as Vec3 } }];
const rev = (id: string, b: string, at: Vec3, z: Vec3 = [0, 0, 1]): AssemblyMate => ({ id, name: id, type: "revolute", a: { instance: "frame", connector: conn(at, z) }, b: { instance: b, connector: conn([0, 0, 0], z) }, value: { value: 0 } });

/** World rotation (degrees about +Z) of an instance. */
const turnZ = (sol: ReturnType<typeof solveAssembly>, id: string) => { const { axis, deg } = quatToAxisAngle(sol.poses[id]!.q); return axis[2] * deg; };

describe("gear suggestions", () => {
  const make = (gearZ: Vec3): AssemblyDoc => ({
    id: "a", name: "A", units: "mm",
    instances: [{ id: "frame", partId: "f", name: "Frame", pose: I, fixed: true }, { id: "pin", partId: "p", name: "Pinion", pose: I }, { id: "gear", partId: "g", name: "Gear", pose: I }],
    mates: [rev("mp", "pin", [0, 0, 0]), rev("mg", "gear", [30, 0, 0], gearZ)],
  });
  const bodies = (id: string) => (id === "pin" ? disc(10) : id === "gear" ? disc(20) : null);

  for (const [what, z] of [["axes the same way", [0, 0, 1]], ["axes opposite", [0, 0, -1]]] as const) {
    it(`meshing gears turn opposite ways at the size ratio (${what})`, () => {
      const asm = make(z as Vec3);
      expect(sizeAcross(asm, asm.mates[0]!, bodies)).toBeCloseTo(20, 9);
      const s = suggestRelation(asm, "gear", "mp", "mg", bodies);
      expect(s.ratio).toBeCloseTo(0.5, 9);
      const rel = newRelation(asm, "gear", "mp", "mg", s.ratio, s.reverse);
      const sol = solveAssembly({ ...asm, mates: [{ ...asm.mates[0]!, value: { value: 30 } }, asm.mates[1]!], relations: [rel] });
      expect(turnZ(sol, "pin")).toBeCloseTo(30, 6);
      expect(turnZ(sol, "gear")).toBeCloseTo(-15, 6);
    });
  }
});

describe("rack suggestions", () => {
  const make = (slideZ: Vec3): AssemblyDoc => ({
    id: "a", name: "A", units: "mm",
    instances: [{ id: "frame", partId: "f", name: "Frame", pose: I, fixed: true }, { id: "pin", partId: "p", name: "Pinion", pose: I }, { id: "rack", partId: "r", name: "Rack", pose: I }],
    mates: [rev("mp", "pin", [0, 0, 0]), { id: "ms", name: "ms", type: "slider", a: { instance: "frame", connector: conn([0, -15, 0], slideZ, [0, 1, 0]) }, b: { instance: "rack", connector: conn([0, 0, 0], slideZ, [0, 1, 0]) }, value: { value: 0 } }],
  });
  // The rack is a bar under the pinion (centre 15 mm below its axis).
  const bodies = (id: string) => (id === "pin" ? disc(10) : id === "rack" ? [{ bbox: { min: [-50, -5, 0] as Vec3, max: [50, 5, 5] as Vec3 } }] : null);
  for (const z of [[1, 0, 0], [-1, 0, 0]] as Vec3[]) {
    it(`the rack moves with the pinion's bottom edge (slide axis ${z[0] > 0 ? "+X" : "-X"})`, () => {
      const asm = make(z);
      const s = suggestRelation(asm, "rack", "mp", "ms", bodies);
      expect(s.ratio).toBeCloseTo(Math.PI * 20, 3);
      const rel = newRelation(asm, "rack", "mp", "ms", s.ratio, s.reverse);
      const sol = solveAssembly({ ...asm, mates: [{ ...asm.mates[0]!, value: { value: 90 } }, asm.mates[1]!], relations: [rel] });
      // A +90° (counter-clockwise) turn carries the bottom edge toward +X by a quarter circumference.
      expect(sol.poses.rack!.p[0]).toBeCloseTo((Math.PI * 20) / 4, 3);
      expect(rotateVec(sol.poses.rack!.q, [1, 0, 0])[0]).toBeCloseTo(1, 9);
    });
  }
});

describe("screws and housekeeping", () => {
  it("screw leads come from the cylinder's diameter (ISO coarse pitch)", () => {
    expect(coarsePitch(8)).toBe(1.25); expect(coarsePitch(6.1)).toBe(1); expect(coarsePitch(12)).toBe(1.75);
    expect(labelDiameter(conn([0, 0, 0], [0, 0, 1], [1, 0, 0], "Cylinder Ø8"))).toBe(8);
    const asm: AssemblyDoc = { id: "a", name: "A", units: "mm", instances: [{ id: "bolt", partId: "b", name: "Bolt", pose: I, fixed: true }, { id: "nut", partId: "n", name: "Nut", pose: I }],
      mates: [{ id: "mc", name: "mc", type: "cylindrical", a: { instance: "bolt", connector: conn([0, 0, 0], [0, 0, 1], [1, 0, 0], "Cylinder Ø8") }, b: { instance: "nut", connector: conn([0, 0, 0]) } }] };
    expect(suggestRelation(asm, "screw", "mc", "mc", () => null)).toEqual({ ratio: 1.25, reverse: false });
    expect(relationMates(asm, "screw", "a").map((m) => m.id)).toEqual(["mc"]);
    expect(relationMates(asm, "gear", "a").map((m) => m.id)).toEqual(["mc"]); // a cylindrical mate turns too
    expect(relationMates(asm, "linear", "b").map((m) => m.id)).toEqual(["mc"]); // …and slides
    const r = newRelation(asm, "screw", "mc", "other");
    expect(r.b.mate).toBe("mc");
    expect(r.name).toBe("Screw 1");
  });

  it("deleting a mate drops the relations that used it", () => {
    const asm: AssemblyDoc = { id: "a", name: "A", units: "mm", instances: [], mates: [rev("m1", "x", [0, 0, 0])],
      relations: [newRelation({}, "gear", "m1", "gone"), newRelation({}, "linear", "m1", "m1")] };
    pruneRelations(asm);
    expect(asm.relations?.length).toBe(1);
    asm.mates = []; pruneRelations(asm);
    expect(asm.relations).toBeUndefined();
  });
});
