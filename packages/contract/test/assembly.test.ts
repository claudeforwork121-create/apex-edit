import { describe, expect, it } from "vitest";
import {
  assemblyDof, composePose, connectorPose, eulerFromQuat, invertPose, poseDistance, quatFromAxisAngle, quatFromEuler, rotateVec,
  solveAssembly, transformPoint, FLICKS_PER_SECOND,
  type AssemblyDoc, type AssemblyInstance, type AssemblyMate, type MateConnector, type RigidPose, type Vec3,
} from "../src";

const I: RigidPose = { p: [0, 0, 0], q: [0, 0, 0, 1] };
const inst = (id: string, pose: RigidPose = I, fixed?: boolean): AssemblyInstance => ({ id, partId: "p", name: id, pose, ...(fixed ? { fixed } : {}) });
const conn = (origin: Vec3, z: Vec3 = [0, 0, 1], x: Vec3 = [1, 0, 0]): MateConnector => ({ origin, z, x });
const close = (a: Vec3, b: Vec3, tol = 1e-9) => { for (let k = 0; k < 3; k++) expect(a[k]).toBeCloseTo(b[k]!, -Math.log10(tol)); };
/** Where a connector's frame lands in assembly space. */
const world = (sol: ReturnType<typeof solveAssembly>, side: AssemblyMate["a"]) => composePose(sol.poses[side.instance]!, connectorPose(side.connector));

describe("rigid maths", () => {
  it("compose, invert and Euler round trips", () => {
    const a: RigidPose = { p: [3, -2, 7], q: quatFromAxisAngle([1, 2, 3], 37) };
    const r = composePose(a, invertPose(a));
    expect(poseDistance(r, I).mm).toBeLessThan(1e-12); expect(poseDistance(r, I).deg).toBeLessThan(1e-6);
    const e: Vec3 = [20, -35, 110];
    close(eulerFromQuat(quatFromEuler(e)), e, 1e-9);
    close(rotateVec(quatFromAxisAngle([0, 0, 1], 90), [1, 0, 0]), [0, 1, 0]);
  });
});

describe("solveAssembly", () => {
  it("fastened mate puts the connectors on top of each other (flip makes faces meet)", () => {
    // Block A: top face at z = 10. Block B: bottom face at z = 0, connector Z pointing down (outward).
    const m: AssemblyMate = { id: "m", name: "Fastened", type: "fastened", a: { instance: "A", connector: conn([5, 5, 10]) }, b: { instance: "B", connector: conn([5, 5, 0], [0, 0, -1]) } };
    const asm = { instances: [inst("A", I, true), inst("B", { p: [100, 0, 0], q: [0, 0, 0, 1] })], mates: [m] };
    // Without flip the outward normals would be aligned (B turned upside down); with flip they oppose.
    const flipped = solveAssembly({ ...asm, mates: [{ ...m, flip: true }] });
    close(flipped.poses.B!.p, [0, 0, 10]);
    expect(poseDistance(flipped.poses.B!, { p: [0, 0, 10], q: [0, 0, 0, 1] }).deg).toBeLessThan(1e-6);
    const aligned = solveAssembly(asm);
    // B's -Z connector now points +Z, so B is turned over about X and sits on A's top.
    close(transformPoint(aligned.poses.B!, [5, 5, 0]), [5, 5, 10]);
    close(rotateVec(aligned.poses.B!.q, [0, 0, -1]), [0, 0, 1]);
    expect(flipped.status.m).toBe("ok"); expect(flipped.grounded.sort()).toEqual(["A", "B"]);
  });

  it("revolute mate turns about the shared axis; slider moves along it; limits clamp", () => {
    const hinge: AssemblyMate = { id: "h", name: "Hinge", type: "revolute", a: { instance: "A", connector: conn([0, 0, 0]) }, b: { instance: "B", connector: conn([0, 0, 0]) }, value: { value: 90 } };
    const sol = solveAssembly({ instances: [inst("A", I, true), inst("B")], mates: [hinge] });
    close(transformPoint(sol.poses.B!, [10, 0, 0]), [0, 10, 0]);
    const lim = solveAssembly({ instances: [inst("A", I, true), inst("B")], mates: [{ ...hinge, limits: { min: -30, max: 45 } }] });
    expect(lim.values.h).toBe(45);
    close(transformPoint(lim.poses.B!, [10, 0, 0]), [10 * Math.cos(Math.PI / 4), 10 * Math.sin(Math.PI / 4), 0]);
    const slide: AssemblyMate = { id: "s", name: "Slide", type: "slider", a: { instance: "A", connector: conn([0, 0, 0], [1, 0, 0], [0, 1, 0]) }, b: { instance: "B", connector: conn([2, 0, 0], [1, 0, 0], [0, 1, 0]) }, value: { value: 25 } };
    const s2 = solveAssembly({ instances: [inst("A", I, true), inst("B")], mates: [slide] });
    close(s2.poses.B!.p, [23, 0, 0]);
  });

  it("keyframed values animate, per-object overrides win", () => {
    const S = FLICKS_PER_SECOND;
    const hinge: AssemblyMate = { id: "h", name: "Hinge", type: "revolute", a: { instance: "A", connector: conn([0, 0, 0]) }, b: { instance: "B", connector: conn([0, 0, 0]) },
      value: { value: 0, keyframes: [{ id: "k0", t: 0, v: 0, interp: "linear" }, { id: "k1", t: 2 * S, v: 180, interp: "linear" }] } };
    const asm = { instances: [inst("A", I, true), inst("B")], mates: [hinge] };
    expect(solveAssembly(asm, S).values.h).toBeCloseTo(90, 9);
    expect(solveAssembly(asm, S, { h: { value: 12 } }).values.h).toBe(12);
  });

  it("chains through several mates, from either side of each mate", () => {
    // Ground C, then B mated as side A of a mate (reverse direction), then A from B.
    const mBC: AssemblyMate = { id: "bc", name: "bc", type: "revolute", a: { instance: "B", connector: conn([0, 0, 0]) }, b: { instance: "C", connector: conn([50, 0, 0]) }, value: { value: 30 } };
    const mAB: AssemblyMate = { id: "ab", name: "ab", type: "revolute", a: { instance: "A", connector: conn([0, 0, 0]) }, b: { instance: "B", connector: conn([40, 0, 0]) }, value: { value: -60 } };
    const asm = { instances: [inst("A"), inst("B"), inst("C", { p: [1, 2, 3], q: quatFromAxisAngle([0, 1, 0], 20) }, true)], mates: [mAB, mBC] };
    const sol = solveAssembly(asm);
    for (const m of asm.mates) {
      const wa = world(sol, m.a), wb = world(sol, m.b);
      // B's frame = A's frame turned by the value about Z.
      const expect_ = composePose(wa, { p: [0, 0, 0], q: quatFromAxisAngle([0, 0, 1], sol.values[m.id]!) });
      expect(poseDistance(expect_, wb).mm).toBeLessThan(1e-9); expect(poseDistance(expect_, wb).deg).toBeLessThan(1e-6);
    }
    expect(sol.poses.C!.p).toEqual([1, 2, 3]);
    expect(assemblyDof(asm, sol)).toBe(2);
  });

  it("loops: a consistent closing mate is redundant, an inconsistent one conflicts", () => {
    const f = (id: string, a: string, b: string, ax: number, bx: number): AssemblyMate => ({ id, name: id, type: "fastened", a: { instance: a, connector: conn([ax, 0, 0]) }, b: { instance: b, connector: conn([bx, 0, 0]) } });
    const asm: Pick<AssemblyDoc, "instances" | "mates"> = { instances: [inst("A", I, true), inst("B"), inst("C")], mates: [f("1", "A", "B", 10, 0), f("2", "B", "C", 10, 0), f("3", "A", "C", 20, 0)] };
    expect(solveAssembly(asm).status["3"]).toBe("redundant");
    const bad = { ...asm, mates: [...asm.mates.slice(0, 2), f("3", "A", "C", 25, 0)] };
    expect(solveAssembly(bad).status["3"]).toBe("conflict");
  });

  it("floating groups keep their own placement; bad and suppressed mates are reported", () => {
    const asm = {
      instances: [inst("A", I, true), inst("B", { p: [0, 50, 0], q: [0, 0, 0, 1] }), inst("C")],
      mates: [
        { id: "x", name: "x", type: "fastened" as const, a: { instance: "B", connector: conn([0, 0, 0]) }, b: { instance: "C", connector: conn([5, 0, 0]) } },
        { id: "y", name: "y", type: "fastened" as const, a: { instance: "A", connector: conn([0, 0, 0]) }, b: { instance: "Z", connector: conn([0, 0, 0]) } },
        { id: "z", name: "z", type: "fastened" as const, suppressed: true, a: { instance: "A", connector: conn([0, 0, 0]) }, b: { instance: "B", connector: conn([0, 0, 0]) } },
      ],
    };
    const sol = solveAssembly(asm);
    expect(sol.floating.sort()).toEqual(["B", "C"]);
    expect(sol.poses.B!.p).toEqual([0, 50, 0]);
    close(sol.poses.C!.p, [-5, 50, 0]);
    expect(sol.status.y).toBe("invalid"); expect(sol.status.z).toBe("suppressed");
    expect(assemblyDof(asm, sol)).toBe(6);
  });

  it("no fixed instance: the first instance is the ground", () => {
    const sol = solveAssembly({ instances: [inst("A", { p: [7, 0, 0], q: [0, 0, 0, 1] }), inst("B")], mates: [] });
    expect(sol.grounded).toEqual(["A"]); expect(sol.floating).toEqual(["B"]);
  });
});
