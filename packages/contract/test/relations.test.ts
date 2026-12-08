import { describe, expect, it } from "vitest";
import {
  assemblyDof, composePose, connectorPose, dragAssembly, FLICKS_PER_SECOND, poseDistance, quatFromAxisAngle, relationDof, relationFactor, solveAssembly, transformPoint,
  type AssemblyInstance, type AssemblyMate, type MateConnector, type MateRelation, type RigidPose, type Vec3,
} from "../src";

const I: RigidPose = { p: [0, 0, 0], q: [0, 0, 0, 1] };
const S = FLICKS_PER_SECOND;
const inst = (id: string, fixed?: boolean): AssemblyInstance => ({ id, partId: "p", name: id, pose: I, ...(fixed ? { fixed } : {}) });
const conn = (origin: Vec3, z: Vec3 = [0, 0, 1], x: Vec3 = [1, 0, 0]): MateConnector => ({ origin, z, x });
const rev = (id: string, ia: string, oa: Vec3, ib: string, ob: Vec3, value?: AssemblyMate["value"]): AssemblyMate =>
  ({ id, name: id, type: "revolute", a: { instance: ia, connector: conn(oa) }, b: { instance: ib, connector: conn(ob) }, ...(value ? { value } : {}) });
const rel = (id: string, type: MateRelation["type"], a: string, b: string, ratio: number, extra: Partial<MateRelation> = {}): MateRelation =>
  ({ id, name: id, type, a: { mate: a }, b: { mate: b }, ratio, ...extra });
const ramp = (from: number, to: number, secs = 1): AssemblyMate["value"] => ({ value: from, keyframes: [{ id: "k0", t: 0, v: from, interp: "linear" }, { id: "k1", t: secs * S, v: to, interp: "linear" }] });
const world = (sol: ReturnType<typeof solveAssembly>, side: AssemblyMate["a"]) => composePose(sol.poses[side.instance]!, connectorPose(side.connector));
/** Every mate holds exactly with its solved values (revolutes here). */
const holds = (sol: ReturnType<typeof solveAssembly>, mates: AssemblyMate[]) => {
  for (const m of mates) {
    const want = composePose(world(sol, m.a), { p: [0, 0, 0], q: quatFromAxisAngle([0, 0, 1], sol.values[m.id]!) });
    expect(poseDistance(want, world(sol, m.b)).mm).toBeLessThan(1e-6);
  }
};

describe("gear relations", () => {
  // Pinion (pitch radius 10) at the origin, gear (pitch radius 20) at x = 30: they mesh at x = 10.
  const gears = (pinion: AssemblyMate["value"], gear?: AssemblyMate["value"]) => ({
    instances: [inst("frame", true), inst("pinion"), inst("gear")],
    mates: [rev("mp", "frame", [0, 0, 0], "pinion", [0, 0, 0], pinion), rev("mg", "frame", [30, 0, 0], "gear", [0, 0, 0], gear ?? { value: 0 })],
    relations: [rel("r", "gear", "mp", "mg", 10 / 20, { reverse: true })],
  });

  it("turns the second gear by the ratio, the other way, so the pitch circles roll without slipping", () => {
    const sol = solveAssembly(gears({ value: 30 }));
    expect(sol.relations?.r).toBe("ok");
    expect(sol.values.mg).toBeCloseTo(-15, 12);
    expect(sol.followed?.mg?.rz).toBe("r");
    // Arc lengths along the pitch circles match: 10 · 30° = 20 · 15°.
    const onPinion = transformPoint(sol.poses.pinion!, [10, 0, 0]), onGear = transformPoint(sol.poses.gear!, [-20, 0, 0]);
    expect(Math.atan2(onPinion[1], onPinion[0]) * 10).toBeCloseTo((Math.PI / 6) * 10, 9);
    expect(Math.atan2(onGear[1], onGear[0] - 30)).toBeCloseTo(Math.PI - Math.PI / 12, 9);
    // Two revolutes, one relation: one degree of freedom.
    expect(assemblyDof(gears({ value: 0 }), sol)).toBe(1);
  });

  it("whichever side is keyed leads; offsets phase the teeth", () => {
    const sol = solveAssembly(gears({ value: 5 }, ramp(0, 60)), S);
    expect(sol.values.mg).toBeCloseTo(60, 12);
    expect(sol.values.mp).toBeCloseTo(-120, 12);
    expect(sol.followed?.mp?.rz).toBe("r");
    const withOffset = gears({ value: 30 }); withOffset.relations[0]!.offset = 9;
    expect(solveAssembly(withOffset).values.mg).toBeCloseTo(-6, 12);
  });

  it("gear trains chain, a motion follows one relation only, and loops of relations conflict", () => {
    const asm = {
      instances: [inst("f", true), inst("a"), inst("b"), inst("c")],
      mates: [rev("ma", "f", [0, 0, 0], "a", [0, 0, 0], { value: 40 }), rev("mb", "f", [50, 0, 0], "b", [0, 0, 0]), rev("mc", "f", [100, 0, 0], "c", [0, 0, 0])],
      // The second relation is written C → B, but B already follows A, so it acts B → C.
      relations: [rel("ab", "gear", "ma", "mb", 2, { reverse: true }), rel("cb", "gear", "mc", "mb", 4)],
    };
    const sol = solveAssembly(asm);
    expect(sol.relations).toEqual({ ab: "ok", cb: "ok" });
    expect(sol.values.mb).toBeCloseTo(-80, 12);
    expect(sol.values.mc).toBeCloseTo(-20, 12); // mb = 4 · mc
    expect(sol.dof).toBe(1);
    // A third relation C → A would close a loop of relations.
    const looped = solveAssembly({ ...asm, relations: [...asm.relations, rel("ca", "gear", "mc", "ma", 1)] });
    expect(looped.relations?.ca).toBe("conflict");
    expect(looped.values.ma).toBe(40);
    // Both sides keyed: conflict, nothing changes.
    const both = solveAssembly({ ...asm, mates: [{ ...asm.mates[0]!, value: ramp(40, 40) }, { ...asm.mates[1]!, value: ramp(0, 10) }, asm.mates[2]!], relations: [asm.relations[0]!] }, S);
    expect(both.relations?.ab).toBe("conflict");
    expect(both.values.mb).toBeCloseTo(10, 12);
  });

  it("invalid relations: missing mate, wrong kind of motion, zero ratio, suppressed", () => {
    const base = gears({ value: 30 });
    const slider: AssemblyMate = { id: "ms", name: "ms", type: "slider", a: { instance: "frame", connector: conn([0, 50, 0]) }, b: { instance: "gear", connector: conn([0, 0, 0]) } };
    const check = (r: MateRelation, mates = base.mates) => solveAssembly({ ...base, mates, relations: [r] }).relations?.[r.id];
    expect(check(rel("x", "gear", "mp", "nope", 1))).toBe("invalid");
    expect(check(rel("x", "gear", "mp", "ms", 1), [base.mates[0]!, slider])).toBe("invalid");
    expect(check(rel("x", "gear", "mp", "mg", 0))).toBe("invalid");
    expect(check(rel("x", "gear", "mp", "mp", 1))).toBe("invalid");
    expect(check(rel("x", "gear", "mp", "mg", 1, { suppressed: true }))).toBe("suppressed");
    expect(solveAssembly({ ...base, relations: [rel("x", "gear", "mp", "mg", 1, { suppressed: true })] }).values.mg).toBe(0);
  });
});

describe("rack, screw and linear relations", () => {
  // Pinion of pitch diameter 20 on a frame; a rack slides along X under it.
  const rack = (pinion: AssemblyMate["value"], limits?: { min: number; max: number }) => ({
    instances: [inst("frame", true), inst("pinion"), inst("rack")],
    mates: [
      rev("mp", "frame", [0, 0, 0], "pinion", [0, 0, 0], pinion),
      { id: "ms", name: "ms", type: "slider" as const, a: { instance: "frame", connector: conn([0, -10, 0], [1, 0, 0], [0, 1, 0]) }, b: { instance: "rack", connector: conn([0, 0, 0], [1, 0, 0], [0, 1, 0]) }, ...(limits ? { limits } : {}) },
    ],
    relations: [rel("r", "rack", "mp", "ms", Math.PI * 20)],
  });

  it("rack and pinion: a quarter turn moves the rack a quarter of the pitch circumference", () => {
    const sol = solveAssembly(rack({ value: 90 }));
    expect(sol.relations?.r).toBe("ok");
    expect(sol.values.ms).toBeCloseTo((Math.PI * 20) / 4, 12);
    expect(transformPoint(sol.poses.rack!, [0, 0, 0])[0]).toBeCloseTo((Math.PI * 20) / 4, 9);
    expect(relationDof(rack({ value: 0 }).relations[0]!, "b", "slider")).toBe("tz");
    expect(relationFactor({ type: "rack", ratio: 360, reverse: true })).toBe(-1);
  });

  it("the rack's end stop holds the pinion back, keeping the relation exact", () => {
    const sol = solveAssembly(rack(ramp(0, 360), { min: 0, max: 10 }), S);
    expect(sol.values.ms).toBeCloseTo(10, 9);
    expect(sol.values.mp).toBeCloseTo((10 / (Math.PI * 20)) * 360, 9);
    expect(sol.relations?.r).toBe("ok");
    // With the pinion also limited so the two can't agree, the rack is clamped and it's a conflict.
    const asm = rack(ramp(0, 360), { min: 0, max: 10 }); asm.mates[0] = { ...asm.mates[0]!, limits: { min: 100, max: 200 } };
    const bad = solveAssembly(asm, S);
    expect(bad.values.ms).toBeCloseTo(10, 9);
    expect(bad.relations?.r).toBe("conflict");
  });

  it("screw: a cylindrical mate's turn drives its own slide by the lead (right-handed unless reversed)", () => {
    const nut: AssemblyMate = { id: "mc", name: "mc", type: "cylindrical", a: { instance: "bolt", connector: conn([0, 0, 0]) }, b: { instance: "nut", connector: conn([0, 0, 0]) }, value: ramp(0, 720, 2), dofs: { tz: { value: 99 } } };
    const asm = { instances: [inst("bolt", true), inst("nut")], mates: [nut], relations: [rel("s", "screw", "mc", "mc", 1.5)] };
    const sol = solveAssembly(asm, 2 * S);
    expect(sol.dofValues?.mc?.tz).toBeCloseTo(3, 12);
    expect(sol.poses.nut!.p[2]).toBeCloseTo(3, 9);
    expect(sol.dof).toBe(1);
    expect(solveAssembly({ ...asm, relations: [rel("s", "screw", "mc", "mc", 1.5, { reverse: true })] }, 2 * S).dofValues?.mc?.tz).toBeCloseTo(-3, 12);
  });

  it("linear: one slide drives another", () => {
    const sl = (id: string, y: number, value?: AssemblyMate["value"]): AssemblyMate => ({ id, name: id, type: "slider", a: { instance: "f", connector: conn([0, y, 0], [1, 0, 0], [0, 1, 0]) }, b: { instance: id, connector: conn([0, 0, 0], [1, 0, 0], [0, 1, 0]) }, ...(value ? { value } : {}) });
    const sol = solveAssembly({ instances: [inst("f", true), inst("s1"), inst("s2")], mates: [sl("s1", 0, { value: 12 }), sl("s2", 50)], relations: [rel("l", "linear", "s1", "s2", 0.25, { offset: 2 })] });
    expect(sol.values.s2).toBeCloseTo(5, 12);
  });
});

describe("relations with closed loops", () => {
  // Four-bar (ground 100, crank 40, coupler 120, rocker 80) from the loop tests.
  const G = 100, A = 40, B = 120, C = 80;
  const fourBar = (crank?: AssemblyMate["value"]) => [
    rev("m1", "ground", [0, 0, 0], "crank", [0, 0, 0], crank),
    rev("m2", "crank", [A, 0, 0], "coupler", [0, 0, 0], { value: 30 }),
    rev("m3", "coupler", [B, 0, 0], "rocker", [0, 0, 0], { value: -150 }),
    rev("m4", "rocker", [C, 0, 0], "ground", [G, 0, 0]),
  ];
  const insts = [inst("ground", true), inst("crank"), inst("coupler"), inst("rocker")];

  it("a loop's free motion leads a gear outside it", () => {
    const mates = [...fourBar(ramp(0, 360, 4)), rev("mo", "ground", [0, -200, 0], "out", [0, 0, 0])];
    // m4 would close the loop on its own; being in a relation, it joins the tree and m3 closes instead.
    const asm = { instances: [...insts, inst("out")], mates, relations: [rel("g", "gear", "m4", "mo", 2)] };
    for (let k = 0; k <= 8; k++) {
      const sol = solveAssembly(asm, (k / 2) * S);
      expect(sol.closing).toEqual(["m3"]);
      expect(sol.relations?.g).toBe("ok");
      expect(sol.status.m3).toBe("ok");
      holds(sol, mates.slice(0, 4));
      expect(sol.values.mo).toBeCloseTo(2 * sol.values.m4!, 9);
    }
    expect(solveAssembly(asm, S).dof).toBe(1);
  });

  it("a keyed motor outside the loop drives the crank through a gear relation, on one branch", () => {
    const mates = [...fourBar(), rev("mm", "ground", [-60, 0, 0], "motor", [0, 0, 0], ramp(0, 720, 4))];
    const asm = { instances: [...insts, inst("motor")], mates, relations: [rel("g", "gear", "mm", "m1", 0.5, { reverse: true })] };
    let lastSign = 0;
    for (let k = 0; k <= 16; k++) {
      const t = (k / 4) * S; const sol = solveAssembly(asm, t);
      const motor = (720 * k) / 16;
      expect(sol.relations?.g).toBe("ok");
      const crank = sol.values.m1!;
      expect(Math.cos(((crank + 0.5 * motor) * Math.PI) / 180)).toBeCloseTo(1, 9); // crank = -motor / 2 (mod 360)
      expect(sol.status[sol.closing![0]!]).toBe("ok");
      holds(sol, mates.slice(0, 4));
      const th = (crank * Math.PI) / 180; const pin: Vec3 = [A * Math.cos(th), A * Math.sin(th), 0];
      const e = transformPoint(sol.poses.coupler!, [B, 0, 0]);
      expect(Math.hypot(e[0] - G, e[1])).toBeCloseTo(C, 6);
      const u = [e[0] - pin[0], e[1] - pin[1]], v = [G - e[0], -e[1]];
      const sign = Math.sign(u[0]! * v[1]! - u[1]! * v[0]!);
      if (lastSign) expect(sign).toBe(lastSign);
      lastSign = sign;
    }
  });

  it("a gear ratio that isn't whole keeps the leader's full turns (no ±180° wrap)", () => {
    const mates = [...fourBar(ramp(0, 540, 1)), rev("mo", "ground", [0, -200, 0], "out", [0, 0, 0])];
    // The crank is keyed, so it leads; m3 is a free loop motion that leads `out` at 1/3.
    const asm = { instances: [...insts, inst("out")], mates, relations: [rel("g", "gear", "m3", "mo", 1 / 3)] };
    const sol = solveAssembly(asm, S);
    expect(sol.relations?.g).toBe("ok");
    expect(sol.closing).toEqual(["m4"]);
    expect(sol.values.mo).toBeCloseTo(sol.values.m3! / 3, 9);
    const p = transformPoint(sol.poses.out!, [10, 0, 0]);
    expect(Math.cos(Math.atan2(p[1] + 200, p[0]) - ((sol.values.m3! / 3) * Math.PI) / 180)).toBeCloseTo(1, 9);
  });
});

describe("dragging through relations", () => {
  it("dragging the driven gear turns the driving one; only the leader's value is written", () => {
    const asm = {
      instances: [inst("frame", true), inst("pinion"), inst("gear")],
      mates: [rev("mp", "frame", [0, 0, 0], "pinion", [0, 0, 0], { value: 0 }), rev("mg", "frame", [30, 0, 0], "gear", [0, 0, 0], { value: 0 })],
      relations: [rel("r", "gear", "mp", "mg", 0.5, { reverse: true })],
    };
    // Grab the gear's rim at its right (x = 50) and pull it up to 90° about the gear centre.
    const r = dragAssembly(asm, 0, "gear", [20, 0, 0], [30, 20, 0])!;
    expect(r).not.toBeNull();
    expect(Object.keys(r.values)).toEqual(["mp"]);
    expect(r.error).toBeLessThan(1e-3);
    expect(r.values.mp!.rz).toBeCloseTo(-180, 2);
    const after = solveAssembly({ ...asm, mates: [{ ...asm.mates[0]!, value: { value: r.values.mp!.rz! } }, asm.mates[1]!] });
    expect(after.values.mg).toBeCloseTo(90, 2);
    expect(poseDistance(after.poses.gear!, r.poses.gear!).mm).toBeLessThan(1e-6);
  });
});
