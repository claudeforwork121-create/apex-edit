import { describe, expect, it } from "vitest";
import {
  assemblyDof, composePose, connectorPose, eulerFromQuat, invertPose, poseDistance, quatFromAxisAngle, quatFromEuler, rotateVec,
  solveAssembly, transformPoint, dragAssembly, FLICKS_PER_SECOND, jointPose, measureJoint, MATE_DOFS,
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

describe("cylindrical, planar and ball mates", () => {
  const S = (id: string, type: AssemblyMate["type"], extra: Partial<AssemblyMate> = {}): AssemblyMate =>
    ({ id, name: id, type, a: { instance: "A", connector: conn([10, 0, 0]) }, b: { instance: "B", connector: conn([0, 0, 0]) }, ...extra });
  it("each motion moves B the way its type says", () => {
    const cyl = solveAssembly({ instances: [inst("A", I, true), inst("B")], mates: [S("c", "cylindrical", { value: { value: 90 }, dofs: { tz: { value: 7 } } })] });
    close(transformPoint(cyl.poses.B!, [5, 0, 0]), [10, 5, 7]);
    expect(cyl.dofValues!.c).toEqual({ rz: 90, tz: 7 });
    const pl = solveAssembly({ instances: [inst("A", I, true), inst("B")], mates: [S("p", "planar", { value: { value: 3 }, dofs: { ty: { value: -4 }, rz: { value: 180 } } })] });
    close(transformPoint(pl.poses.B!, [1, 0, 0]), [12, -4, 0]);
    const ball = solveAssembly({ instances: [inst("A", I, true), inst("B")], mates: [S("b", "ball", { value: { value: 0 }, dofs: { ry: { value: 90 } } })] });
    // Tilt 90° about Y: B's +X arm points down -Z from the ball centre at (10,0,0).
    close(transformPoint(ball.poses.B!, [5, 0, 0]), [10, 0, -5]);
    expect(assemblyDof({ instances: [inst("A", I, true), inst("B")], mates: [S("b", "ball")] }, ball)).toBe(3);
  });

  it("dof limits clamp the extra motions", () => {
    const sol = solveAssembly({ instances: [inst("A", I, true), inst("B")], mates: [S("c", "cylindrical", { dofs: { tz: { value: 99 } }, dofLimits: { tz: { min: 0, max: 20 } } })] });
    expect(sol.dofValues!.c!.tz).toBe(20);
  });

  it("measureJoint reads back what jointPose made, for every type", () => {
    const sets: Record<string, Record<string, number>> = {
      revolute: { rz: 33 }, slider: { tz: -12 }, cylindrical: { rz: -140, tz: 4 }, planar: { tx: 5, ty: -2, rz: 75 }, ball: { rz: 40, ry: -25, rx: 60 },
    };
    for (const [type, v] of Object.entries(sets)) {
      const t = type as AssemblyMate["type"]; const first = MATE_DOFS[t][0]!;
      const m = measureJoint(t, jointPose(t, v[first]!, v));
      for (const k of Object.keys(v)) expect(m[k as keyof typeof m]).toBeCloseTo(v[k]!, 9);
    }
  });
});

describe("closed loops", () => {
  // Planar four-bar: ground 100, crank 40, coupler 120, rocker 80 (Grashof crank-rocker).
  const G = 100, A = 40, B = 120, C = 80;
  const rev = (id: string, ia: string, oa: Vec3, ib: string, ob: Vec3, value?: AssemblyMate["value"]): AssemblyMate =>
    ({ id, name: id, type: "revolute", a: { instance: ia, connector: conn(oa) }, b: { instance: ib, connector: conn(ob) }, ...(value ? { value } : {}) });
  const S = FLICKS_PER_SECOND;
  const fourBar = (crank: AssemblyMate["value"], extra: Partial<AssemblyMate> = {}) => ({
    instances: [inst("ground", I, true), inst("crank"), inst("coupler"), inst("rocker")],
    mates: [
      rev("m1", "ground", [0, 0, 0], "crank", [0, 0, 0], crank),
      rev("m2", "crank", [A, 0, 0], "coupler", [0, 0, 0], { value: 30 }),
      rev("m3", "coupler", [B, 0, 0], "rocker", [0, 0, 0], { value: -150 }),
      { ...rev("m4", "rocker", [C, 0, 0], "ground", [G, 0, 0]), ...extra },
    ],
  });
  const joint = (sol: ReturnType<typeof solveAssembly>) => transformPoint(sol.poses.coupler!, [B, 0, 0]);

  it("solves a four-bar at any crank angle, on one branch, with 1 degree of freedom", () => {
    const asm = fourBar({ value: 0, keyframes: [{ id: "k0", t: 0, v: 0, interp: "linear" }, { id: "k1", t: 4 * S, v: 360, interp: "linear" }] });
    let lastSign = 0;
    for (let deg = 0; deg <= 360; deg += 15) {
      const sol = solveAssembly(asm, (deg / 360) * 4 * S);
      for (const id of ["m2", "m3", "m4"]) expect(sol.status[id]).toBe("ok");
      const th = (deg * Math.PI) / 180; const pin: Vec3 = [A * Math.cos(th), A * Math.sin(th), 0];
      const e = joint(sol);
      expect(Math.hypot(e[0] - pin[0], e[1] - pin[1])).toBeCloseTo(B, 6);
      expect(Math.hypot(e[0] - G, e[1])).toBeCloseTo(C, 6);
      expect(Math.abs(e[2])).toBeLessThan(1e-9);
      // Every mate holds exactly (loop closed at the rocker pivot).
      for (const m of asm.mates) {
        const want = composePose(world(sol, m.a), { p: [0, 0, 0], q: quatFromAxisAngle([0, 0, 1], sol.values[m.id]!) });
        expect(poseDistance(want, world(sol, m.b)).mm).toBeLessThan(1e-6);
      }
      // Same assembly mode all the way round: the coupler-rocker turn keeps its sign.
      const u = [e[0] - pin[0], e[1] - pin[1]], v = [G - e[0], -e[1]];
      const sign = Math.sign(u[0]! * v[1]! - u[1]! * v[0]!);
      if (lastSign) expect(sign).toBe(lastSign);
      lastSign = sign;
      expect(assemblyDof(asm, sol)).toBe(1);
    }
  });

  it("closes from a straight, unfolded start (every value 0) and reads angles within ±180°", () => {
    const asm = fourBar({ value: 0 }); asm.mates[1] = { ...asm.mates[1]!, value: { value: 0 } }; asm.mates[2] = { ...asm.mates[2]!, value: { value: 0 } };
    const sol = solveAssembly(asm);
    expect(sol.status.m4).toBe("ok");
    const e = joint(sol); expect(Math.hypot(e[0] - G, e[1])).toBeCloseTo(C, 6);
    for (const id of ["m1", "m2", "m3", "m4"]) expect(Math.abs(sol.values[id]!)).toBeLessThanOrEqual(180);
  });

  it("is deterministic: a frame solves the same whatever was solved before", () => {
    const asm = fourBar({ value: 0, keyframes: [{ id: "k0", t: 0, v: 0, interp: "linear" }, { id: "k1", t: S, v: 270, interp: "linear" }] });
    const a = solveAssembly(asm, 0.8 * S); solveAssembly(asm, 0.1 * S);
    const b = solveAssembly(asm, 0.8 * S);
    expect(poseDistance(a.poses.rocker!, b.poses.rocker!).mm).toBe(0);
  });

  it("a driving mate keeps its value; without one the free values settle near where they were", () => {
    const driven = solveAssembly(fourBar({ value: 60 }, {}), 0);
    // Crank isn't keyed, so it's free too: everything settles near the stored values.
    expect(driven.status.m4).toBe("ok");
    const asm = fourBar({ value: 60 }); asm.mates[0] = { ...asm.mates[0]!, drive: true };
    const sol = solveAssembly(asm);
    expect(sol.values.m1).toBe(60);
    const e = joint(sol);
    expect(Math.hypot(e[0] - A * Math.cos(Math.PI / 3), e[1] - A * Math.sin(Math.PI / 3))).toBeCloseTo(B, 6);
  });

  it("driving the mate that was listed last still drives (drivers join the tree first)", () => {
    const asm = fourBar({ value: 0 }, { drive: true, value: { value: 100 } });
    const sol = solveAssembly(asm);
    expect(sol.values.m4).toBe(100);
    expect(sol.status).toEqual({ m1: "ok", m2: "ok", m3: "ok", m4: "ok" });
    // The coupler joint sits where the rocker angle puts it, and the linkage is closed.
    const th = (100 * Math.PI) / 180; const e = joint(sol);
    close(e, [G - C * Math.cos(th), C * Math.sin(th), 0], 1e-6); // side A is the rocker: ground = rocker · R(100°)
    const pin = transformPoint(sol.poses.crank!, [A, 0, 0]);
    expect(Math.hypot(e[0] - pin[0], e[1] - pin[1])).toBeCloseTo(B, 6);
    // 170° puts the joint out of the crank and coupler's reach.
    expect(solveAssembly(fourBar({ value: 0 }, { drive: true, value: { value: 170 } })).status.m3).toBe("conflict");
  });

  it("an unreachable loop is a conflict and leaves the parts where the tree put them", () => {
    const asm = fourBar({ value: 0 }); asm.mates[0] = { ...asm.mates[0]!, drive: true };
    asm.mates[3] = rev("m4", "rocker", [C, 0, 0], "ground", [400, 0, 0]); // pivot too far away to reach
    const sol = solveAssembly(asm);
    expect(sol.status.m4).toBe("conflict");
    for (const k of ["crank", "coupler", "rocker"]) for (const x of sol.poses[k]!.p) expect(Number.isFinite(x)).toBe(true);
  });

  it("slider-crank: a cylindrical-free piston follows a keyed crank", () => {
    // Crank r = 30 about Z at the origin; rod 100; piston slides along X on the ground.
    const r = 30, L = 100;
    const asm = {
      instances: [inst("g", I, true), inst("crank"), inst("rod"), inst("piston")],
      mates: [
        rev("c", "g", [0, 0, 0], "crank", [0, 0, 0], { value: 0, keyframes: [{ id: "a", t: 0, v: 0, interp: "linear" as const }, { id: "b", t: S, v: 180, interp: "linear" as const }] }),
        rev("r1", "crank", [r, 0, 0], "rod", [0, 0, 0], { value: 0 }),
        rev("r2", "rod", [L, 0, 0], "piston", [0, 0, 0], { value: 0 }),
        { id: "s", name: "s", type: "slider" as const, a: { instance: "g", connector: conn([0, 0, 0], [1, 0, 0], [0, 1, 0]) }, b: { instance: "piston", connector: conn([0, 0, 0], [1, 0, 0], [0, 1, 0]) } },
      ],
    };
    for (const deg of [0, 30, 90, 150]) {
      const sol = solveAssembly(asm, (deg / 180) * S);
      const th = (deg * Math.PI) / 180;
      const x = r * Math.cos(th) + Math.sqrt(L * L - (r * Math.sin(th)) ** 2);
      expect(sol.status.s).toBe("ok");
      close(transformPoint(sol.poses.piston!, [0, 0, 0]), [x, 0, 0], 1e-6);
      expect(sol.values.s).toBeCloseTo(x, 6);
    }
  });

  it("closed fastened loops with nothing free stay redundant or conflicting", () => {
    const f = (id: string, a: string, b: string, ax: number, bx: number): AssemblyMate => ({ id, name: id, type: "fastened", a: { instance: a, connector: conn([ax, 0, 0]) }, b: { instance: b, connector: conn([bx, 0, 0]) } });
    const asm = { instances: [inst("A", I, true), inst("B"), inst("C")], mates: [f("1", "A", "B", 10, 0), f("2", "B", "C", 10, 0), f("3", "A", "C", 20, 0)] };
    const sol = solveAssembly(asm);
    expect(sol.status["3"]).toBe("redundant"); expect(assemblyDof(asm, sol)).toBe(0);
  });
});


describe("dragAssembly (drag a mated part)", () => {
  const rev = (id: string, ia: string, oa: Vec3, ib: string, ob: Vec3, value = 0, extra: Partial<AssemblyMate> = {}): AssemblyMate =>
    ({ id, name: id, type: "revolute", a: { instance: ia, connector: conn(oa) }, b: { instance: ib, connector: conn(ob) }, value: { value }, ...extra });
  /** Write a drag's values back as plain values (what the UI does without keyframes). */
  const apply = <T extends { instances: AssemblyInstance[]; mates: AssemblyMate[] }>(asm: T, values: Record<string, Partial<Record<string, number>>>): T => ({
    ...asm,
    mates: asm.mates.map((m) => {
      const v = values[m.id]; if (!v) return m;
      const first = MATE_DOFS[m.type][0]!; const out = { ...m, dofs: { ...m.dofs } };
      for (const [d, x] of Object.entries(v)) { if (d === first) out.value = { value: x! }; else (out.dofs as Record<string, { value: number }>)[d] = { value: x! }; }
      return out;
    }),
  });

  it("a hinged arm turns so its tip lands on the target (or as near as the circle allows)", () => {
    const asm = { instances: [inst("base", I, true), inst("arm")], mates: [rev("h", "base", [0, 0, 0], "arm", [0, 0, 0])] };
    const th = (40 * Math.PI) / 180;
    const r = dragAssembly(asm, 0, "arm", [50, 0, 0], [50 * Math.cos(th), 50 * Math.sin(th), 0])!;
    expect(r.values.h!.rz).toBeCloseTo(40, 3);
    expect(r.error).toBeLessThan(1e-3);
    // Off the circle (and off its plane): the nearest angle, 90° here.
    const far = dragAssembly(asm, 0, "arm", [50, 0, 0], [0, 200, 30])!;
    expect(far.values.h!.rz).toBeCloseTo(90, 3);
    expect(far.error).toBeCloseTo(Math.hypot(150, 30), 2);
    // Limits hold.
    const lim = dragAssembly({ ...asm, mates: [{ ...asm.mates[0]!, limits: { min: -20, max: 25 } }] }, 0, "arm", [50, 0, 0], [0, 50, 0])!;
    expect(lim.values.h!.rz).toBeCloseTo(25, 9);
  });

  it("a slider moves by the drag's component along its axis", () => {
    const slide: AssemblyMate = { id: "s", name: "s", type: "slider", a: { instance: "g", connector: conn([0, 0, 0], [1, 0, 0], [0, 1, 0]) }, b: { instance: "car", connector: conn([0, 0, 0], [1, 0, 0], [0, 1, 0]) }, value: { value: 10 } };
    const r = dragAssembly({ instances: [inst("g", I, true), inst("car")], mates: [slide] }, 0, "car", [5, 0, 0], [42, 17, -3])!;
    expect(r.values.s!.tz).toBeCloseTo(37, 3);
    expect(r.error).toBeCloseTo(Math.hypot(17, 3), 3);
  });

  it("a two-link chain reaches a point (elbow and shoulder both turn) and stays on its elbow side", () => {
    const asm = { instances: [inst("g", I, true), inst("upper"), inst("fore")], mates: [rev("sh", "g", [0, 0, 0], "upper", [0, 0, 0], 20), rev("el", "upper", [60, 0, 0], "fore", [0, 0, 0], 40)] };
    let cur = asm;
    // Drag in small steps along a path, the way pointer moves arrive.
    for (let k = 1; k <= 10; k++) {
      const target: Vec3 = [80 - k * 3, 20 + k * 4, 0];
      const r = dragAssembly(cur, 0, "fore", [40, 0, 0], target)!;
      expect(r.error).toBeLessThan(1e-3);
      cur = apply(cur, r.values);
      expect(evalOf(cur.mates[1]!)).toBeGreaterThan(0); // elbow keeps bending the same way
    }
  });

  it("four-bar: dragging the coupler moves the crank and rocker with the loop kept closed", () => {
    const A = 40, B = 120, C = 80, G = 100;
    const base = solveAssembly({
      instances: [inst("ground", I, true), inst("crank"), inst("coupler"), inst("rocker")],
      mates: [rev("m1", "ground", [0, 0, 0], "crank", [0, 0, 0], 60), rev("m2", "crank", [A, 0, 0], "coupler", [0, 0, 0], 30), rev("m3", "coupler", [B, 0, 0], "rocker", [0, 0, 0], -150), rev("m4", "rocker", [C, 0, 0], "ground", [G, 0, 0])],
    });
    // Start from a settled, closed configuration.
    let asm = apply({
      instances: [inst("ground", I, true), inst("crank"), inst("coupler"), inst("rocker")],
      mates: [rev("m1", "ground", [0, 0, 0], "crank", [0, 0, 0], 60), rev("m2", "crank", [A, 0, 0], "coupler", [0, 0, 0], 30), rev("m3", "coupler", [B, 0, 0], "rocker", [0, 0, 0], -150), rev("m4", "rocker", [C, 0, 0], "ground", [G, 0, 0])],
    }, base.dofValues as Record<string, Partial<Record<string, number>>>);
    const mid: Vec3 = [B / 2, 0, 0];
    const start = transformPoint(solveAssembly(asm).poses.coupler!, mid);
    let crank0 = evalOf(asm.mates[0]!);
    for (let k = 1; k <= 8; k++) {
      const target: Vec3 = [start[0] + k * 2, start[1] + k * 1.5, 0];
      const r = dragAssembly(asm, 0, "coupler", mid, target)!;
      expect(r.closed).toBe(true);
      expect(r.values.m1).toBeDefined();
      asm = apply(asm, r.values);
      const sol = solveAssembly(asm);
      for (const id of ["m2", "m3", "m4"]) expect(sol.status[id]).toBe("ok");
      // The re-solved assembly shows what the drag showed (the stored values are already closed).
      expect(poseDistance(sol.poses.coupler!, r.poses.coupler!).mm).toBeLessThan(1e-4);
      // One degree of freedom: the point follows its coupler curve, so it lands on the curve's
      // nearest point to the target. Turning the crank either way from there only gets further.
      const got = transformPoint(sol.poses.coupler!, mid);
      const d0 = Math.hypot(got[0] - target[0], got[1] - target[1]);
      expect(d0).toBeCloseTo(r.error, 3);
      for (const dd of [-0.5, 0.5]) {
        const turned = solveAssembly({ ...asm, mates: asm.mates.map((m) => (m.id === "m1" ? { ...m, value: { value: evalOf(m) + dd }, drive: true } : m)) });
        const p = transformPoint(turned.poses.coupler!, mid);
        expect(Math.hypot(p[0] - target[0], p[1] - target[1])).toBeGreaterThan(d0 - 1e-6);
      }
      expect(evalOf(asm.mates[0]!)).not.toBe(crank0); crank0 = evalOf(asm.mates[0]!);
    }
  });

  it("floating, fixed and fastened-only parts aren't dragged through mates", () => {
    const fast: AssemblyMate = { id: "f", name: "f", type: "fastened", a: { instance: "g", connector: conn([0, 0, 0]) }, b: { instance: "b", connector: conn([0, 0, 0]) } };
    expect(dragAssembly({ instances: [inst("g", I, true), inst("b")], mates: [fast] }, 0, "b", [0, 0, 0], [5, 0, 0])).toBeNull();
    expect(dragAssembly({ instances: [inst("g", I, true), inst("free")], mates: [] }, 0, "free", [0, 0, 0], [5, 0, 0])).toBeNull();
    const hinge = rev("h", "g", [0, 0, 0], "b", [0, 0, 0]);
    expect(dragAssembly({ instances: [inst("g", I, true), inst("b")], mates: [hinge] }, 0, "g", [0, 0, 0], [5, 0, 0])).toBeNull();
  });
});
const evalOf = (m: AssemblyMate) => m.value?.value ?? 0;
