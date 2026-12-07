/**
 * Assembly helpers on real kernel geometry: connectors inferred from a hole's rim, a pin's
 * cylinder and a flat face; a pin mated into the hole lands on the hole's axis; inserting places
 * new instances clear of the old; mate keys.
 */
import { beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { createRequire } from "node:module";
import {
  evaluate, FLICKS_PER_SECOND, rotateVec, solveAssembly, transformPoint,
  type AssemblyDoc, type CadFeature, type CadMeshBody, type CadSketchFeature, type PartDoc, type Vec3,
} from "@apex/contract";
import { initKernel, rebuild } from "../../../packages/engine/src/cad/kernel";
import {
  connectorFromEdge, connectorFromFace, fitCircle3, fitSphere, makeInstance, newAssembly, newMate, placedBox, setMateDof, setMateValue, settleLoops, symEigen3, toggleMateKey, uniqueName,
} from "../src/renderer/panels/cad/assembly-model";

const require = createRequire(import.meta.url);
beforeAll(async () => {
  const entry = require.resolve("replicad-opencascadejs");
  const factory = (await import("replicad-opencascadejs")).default as (o: object) => Promise<unknown>;
  initKernel(await factory({ locateFile: (f: string) => path.join(path.dirname(entry), f), print: () => undefined, printErr: () => undefined }));
}, 60_000);

const sketch = (id: string, plane: CadSketchFeature["plane"], build: (s: { p: (x: number, y: number) => string; rect: (x0: number, y0: number, x1: number, y1: number) => void; circle: (x: number, y: number, r: number) => void }) => void): CadSketchFeature => {
  const sk: CadSketchFeature = { id, name: id, type: "sketch", plane, points: [], curves: [], constraints: [] }; let n = 0;
  const p = (x: number, y: number) => { const pid = `${id}p${n++}`; sk.points.push({ id: pid, x, y }); return pid; };
  const line = (a: string, b: string) => sk.curves.push({ id: `${id}c${n++}`, type: "line", a, b });
  build({
    p,
    rect: (x0, y0, x1, y1) => { const a = p(x0, y0), b = p(x1, y0), c = p(x1, y1), d = p(x0, y1); line(a, b); line(b, c); line(c, d); line(d, a); },
    circle: (x, y, r) => { const c = p(x, y); sk.curves.push({ id: `${id}c${n++}`, type: "circle", c, r }); },
  });
  return sk;
};
const ext = (id: string, sk: string, depth: number, op: "new" | "remove" = "new"): CadFeature => ({ id, name: id, type: "extrude", sketch: sk, depth, end: op === "remove" ? "throughAll" : "blind", op, ...(op === "remove" ? { flip: true } : {}) });

// Plate 60×40×8 with a Ø10 through hole at (15, 0).
const plate: PartDoc = { id: "plate", name: "Plate", units: "mm", features: [
  sketch("s1", { kind: "std", name: "Top" }, (s) => s.rect(-30, -20, 30, 20)), ext("e1", "s1", 8),
  sketch("s2", { kind: "std", name: "Top", offset: 8 }, (s) => s.circle(15, 0, 5)), ext("e2", "s2", 0, "remove"),
] };
// Pin Ø10 × 30 standing on the origin.
const pin: PartDoc = { id: "pin", name: "Pin", units: "mm", features: [sketch("s1", { kind: "std", name: "Top" }, (s) => s.circle(0, 0, 5)), ext("e1", "s1", 30)] };

const near = (a: Vec3, b: Vec3, tol = 1e-3) => { for (let k = 0; k < 3; k++) expect(Math.abs(a[k]! - b[k]!)).toBeLessThan(tol); };

describe("assembly connectors on real geometry", () => {
  it("hole rim → centre and axis out of the top face; pin cylinder → axis at the clicked end", () => {
    const pb = rebuild(plate).bodies[0]!;
    // The rim of the hole on the top face (z = 8).
    const rim = pb.edges.find((e) => Math.abs(e.mid[2] - 8) < 1e-6 && Math.hypot(e.mid[0] - 15, e.mid[1]) > 4.9 && Math.hypot(e.mid[0] - 15, e.mid[1]) < 5.1)!;
    expect(rim).toBeTruthy();
    const c = connectorFromEdge(pb, rim.index)!;
    near(c.origin, [15, 0, 8]); near(c.z, [0, 0, 1]); expect(c.label).toContain("Ø10");
    // Bottom rim: Z comes from the bottom face (outward, -Z).
    const low = pb.edges.find((e) => Math.abs(e.mid[2]) < 1e-6 && Math.hypot(e.mid[0] - 15, e.mid[1]) < 5.1 && Math.hypot(e.mid[0] - 15, e.mid[1]) > 4.9)!;
    near(connectorFromEdge(pb, low.index)!.z, [0, 0, -1]);
    // A straight edge gives its midpoint and direction.
    const straight = pb.edges.find((e) => Math.abs(e.mid[1] - 20) < 1e-6 && Math.abs(e.mid[2] - 8) < 1e-6)!;
    const sc = connectorFromEdge(pb, straight.index)!;
    near(sc.origin, [0, 20, 8]); expect(Math.abs(sc.z[0])).toBeCloseTo(1, 6);

    const nb = rebuild(pin).bodies[0]!;
    const side = nb.faces.find((f) => !f.plane)!;
    const top = connectorFromFace(nb, side.index, [5, 0, 28])!;
    near(top.origin, [0, 0, 30]); near(top.z, [0, 0, 1]); expect(top.label).toContain("Cylinder");
    const bottom = connectorFromFace(nb, side.index, [0, 5, 1])!;
    near(bottom.origin, [0, 0, 0]); near(bottom.z, [0, 0, -1]);
    // Flat faces use their centre and normal.
    const cap = nb.faces.find((f) => f.plane && f.normal[2] > 0.99)!;
    const fc = connectorFromFace(nb, cap.index, [1, 1, 30])!;
    near(fc.origin, [0, 0, 30]); near(fc.z, [0, 0, 1]); expect(fc.label).toBe("Face");
  });

  it("a pin mated revolute into the hole sits on the hole's axis and spins about it", () => {
    const pb = rebuild(plate).bodies[0]!, nb = rebuild(pin).bodies[0]!;
    const rim = pb.edges.find((e) => Math.abs(e.mid[2] - 8) < 1e-6 && Math.abs(Math.hypot(e.mid[0] - 15, e.mid[1]) - 5) < 0.1)!;
    const pinBottom = connectorFromFace(nb, nb.faces.find((f) => !f.plane)!.index, [0, 5, 1])!;
    let asm: AssemblyDoc = newAssembly("Test");
    const bodies = (id: string) => [id === "plate" ? pb : nb] as CadMeshBody[];
    const i1 = makeInstance(asm, plate, bodies); asm = { ...asm, instances: [i1] };
    const i2 = makeInstance(asm, pin, bodies); asm = { ...asm, instances: [i1, i2] };
    expect(i1.fixed).toBe(true); expect(i2.fixed).toBeUndefined();
    // Inserted clear of the plate (+X, 20 mm gap).
    expect(placedBox([nb], i2.pose)!.min[0]).toBeCloseTo(30 + 20, 6);
    const mate = newMate(asm, "revolute", { instance: i1.id, connector: connectorFromEdge(pb, rim.index)! }, { instance: i2.id, connector: pinBottom });
    expect(mate.flip).toBe(true); expect(mate.name).toBe("Revolute 1");
    // Flip: the pin's bottom (Z down) meets the rim (Z up), so the pin stands on the plate's top at the hole.
    for (const deg of [0, 37, 200]) {
      mate.value = { value: deg };
      const sol = solveAssembly({ ...asm, mates: [mate] });
      const pose = sol.poses[i2.id]!;
      near(transformPoint(pose, [0, 0, 0]), [15, 0, 8]);
      near(transformPoint(pose, [0, 0, 30]), [15, 0, 38]);
      // The pin stays upright; its X axis stays level and turns with the value (checked below).
      const x = rotateVec(pose.q, [1, 0, 0]);
      expect(Math.hypot(x[0], x[1])).toBeCloseTo(1, 6);
    }
    const a0 = rotateVec(solveAssembly({ ...asm, mates: [{ ...mate, value: { value: 0 } }] }).poses[i2.id]!.q, [1, 0, 0]);
    const a90 = rotateVec(solveAssembly({ ...asm, mates: [{ ...mate, value: { value: 90 } }] }).poses[i2.id]!.q, [1, 0, 0]);
    expect(a0[0] * a90[0] + a0[1] * a90[1]).toBeCloseTo(0, 6);
    expect(uniqueName({ ...asm, instances: [i1, i2] }, "Pin")).toBe("Pin 2");
  });
});

describe("assembly helpers", () => {
  it("keys mate values and edits the key at the current time", () => {
    const S = FLICKS_PER_SECOND;
    const m = newMate(newAssembly("A"), "slider", { instance: "a", connector: { origin: [0, 0, 0], z: [0, 0, 1], x: [1, 0, 0] } }, { instance: "b", connector: { origin: [0, 0, 0], z: [0, 0, 1], x: [1, 0, 0] } });
    setMateValue(m, 5, 0); expect(m.value).toEqual({ value: 5 });
    toggleMateKey(m, 5, 0); setMateValue(m, 40, 2 * S);
    expect(m.value!.keyframes!.map((k) => [k.t, k.v])).toEqual([[0, 5], [2 * S, 40]]);
    expect(evaluate(m.value!, S)).toBeCloseTo(22.5, 6);
    setMateValue(m, 10, 2 * S); expect(m.value!.keyframes![1]!.v).toBe(10);
    toggleMateKey(m, 10, 2 * S); toggleMateKey(m, 5, 0); expect(m.value!.keyframes).toBeUndefined();
  });

  it("fits circles and eigenvectors exactly", () => {
    const pts: Vec3[] = []; for (let i = 0; i < 16; i++) { const a = i * 0.3; pts.push([3 + 7 * Math.cos(a), -2, 5 + 7 * Math.sin(a)]); }
    const c = fitCircle3(pts)!; near(c.c, [3, -2, 5], 1e-9); expect(c.r).toBeCloseTo(7, 9); expect(Math.abs(c.n[1])).toBeCloseTo(1, 9);
    expect(fitCircle3([[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]])).toBeNull();
    const e = symEigen3([[2, 1, 0], [1, 2, 0], [0, 0, 5]]);
    expect(e.values.map((v) => Math.round(v * 1e9) / 1e9)).toEqual([1, 3, 5]);
  });
});

describe("ball, cylindrical and planar mates", () => {
  // A Ø20 ball: a half disc in the Front plane revolved about its straight edge.
  const ball: PartDoc = { id: "ball", name: "Ball", units: "mm", features: [
    (() => {
      const sk: CadSketchFeature = { id: "s1", name: "s1", type: "sketch", plane: { kind: "std", name: "Front" }, constraints: [],
        points: [{ id: "c", x: 0, y: 0 }, { id: "a", x: 0, y: -10 }, { id: "b", x: 0, y: 10 }, { id: "x0", x: 0, y: -15 }, { id: "x1", x: 0, y: 15 }],
        curves: [{ id: "arc", type: "arc", c: "c", a: "a", b: "b" }, { id: "cl", type: "line", a: "b", b: "a" }, { id: "ax", type: "line", a: "x0", b: "x1", construction: true }] };
      return sk;
    })(),
    { id: "r1", name: "r1", type: "revolve", sketch: "s1", axis: "ax", angle: 360, op: "new" },
  ] };

  it("a sphere face gives its centre; a ball mate turns the part about it", () => {
    const bb = rebuild(ball).bodies[0]!;
    expect(bb.volume).toBeCloseTo((4 / 3) * Math.PI * 1000, 0);
    const face = bb.faces.find((f) => !f.plane)!;
    const c = connectorFromFace(bb, face.index, [10, 0, 0])!;
    expect(c.label).toContain("Sphere Ø20");
    near(c.origin, [0, 0, 0], 1e-3); near(c.z, [1, 0, 0], 1e-3);
    // Socket: the plate's hole rim, ball centre on it; tilt 90° and the ball's +X point swings.
    const pb = rebuild(plate).bodies[0]!;
    const rim = pb.edges.find((e) => Math.abs(e.mid[2] - 8) < 1e-6 && Math.abs(Math.hypot(e.mid[0] - 15, e.mid[1]) - 5) < 0.1)!;
    const m = newMate(newAssembly("A"), "ball", { instance: "p", connector: connectorFromEdge(pb, rim.index)! }, { instance: "b", connector: c });
    expect(m.dofs).toEqual({ ry: { value: 0 }, rx: { value: 0 } });
    const inst = (id: string, partId: string, fixed?: boolean) => ({ id, partId, name: id, pose: { p: [0, 0, 0] as Vec3, q: [0, 0, 0, 1] as [number, number, number, number] }, ...(fixed ? { fixed } : {}) });
    for (const [rz, ry] of [[0, 0], [30, 45], [-120, 80]]) {
      setMateDof(m, "rz", rz!, 0); setMateDof(m, "ry", ry!, 0);
      const sol = solveAssembly({ instances: [inst("p", "plate", true), inst("b", "ball")], mates: [m] });
      near(transformPoint(sol.poses.b!, [0, 0, 0]), [15, 0, 8], 1e-3); // centre stays on the socket
      expect(sol.dofValues![m.id]).toEqual({ rz, ry, rx: 0 });
    }
  });

  it("fitSphere is exact and rejects circles", () => {
    const pts: Vec3[] = []; for (let i = 0; i < 40; i++) { const u = i * 0.7, v = i * 0.31; pts.push([2 + 6 * Math.cos(u) * Math.sin(v + 0.2), -1 + 6 * Math.sin(u) * Math.sin(v + 0.2), 4 + 6 * Math.cos(v + 0.2)]); }
    const f = fitSphere(pts)!; near(f.c, [2, -1, 4], 1e-9); expect(f.r).toBeCloseTo(6, 9);
    const ring: Vec3[] = []; for (let i = 0; i < 20; i++) ring.push([Math.cos(i), Math.sin(i), 0]);
    expect(fitSphere(ring)).toBeNull();
  });

  it("keys every motion of a mate together, and settleLoops stores the solved loop", () => {
    const S = FLICKS_PER_SECOND;
    const conn = (o: Vec3) => ({ origin: o, z: [0, 0, 1] as Vec3, x: [1, 0, 0] as Vec3 });
    const asm = newAssembly("Linkage");
    const m = newMate(asm, "cylindrical", { instance: "a", connector: conn([0, 0, 0]) }, { instance: "b", connector: conn([0, 0, 0]) });
    toggleMateKey(m, { rz: 10, tz: 2 }, 0); setMateDof(m, "tz", 8, S);
    expect(m.value!.keyframes!.map((k) => k.v)).toEqual([10]);
    expect(m.dofs!.tz!.keyframes!.map((k) => [k.t, k.v])).toEqual([[0, 2], [S, 8]]);
    toggleMateKey(m, {}, 0); expect(m.value!.keyframes).toBeUndefined();
    // Four-bar (40/120/80 over 100) with the crank driven at 60°: the stored coupler and rocker angles become the closed pose.
    const inst = (id: string, fixed?: boolean) => ({ id, partId: "p", name: id, pose: { p: [0, 0, 0] as Vec3, q: [0, 0, 0, 1] as [number, number, number, number] }, ...(fixed ? { fixed } : {}) });
    const rev = (ia: string, oa: Vec3, ib: string, ob: Vec3, v = 0) => { const x = newMate(asm, "revolute", { instance: ia, connector: conn(oa) }, { instance: ib, connector: conn(ob) }); x.flip = undefined; x.value = { value: v }; return x; };
    const four: AssemblyDoc = { ...asm, instances: [inst("g", true), inst("c"), inst("k"), inst("r")],
      mates: [{ ...rev("g", [0, 0, 0], "c", [0, 0, 0], 60), drive: true }, rev("c", [40, 0, 0], "k", [0, 0, 0], 30), rev("k", [120, 0, 0], "r", [0, 0, 0], -150), rev("r", [80, 0, 0], "g", [100, 0, 0])] };
    const before = solveAssembly(four);
    settleLoops(four);
    expect(four.mates[0]!.value!.value).toBe(60);
    expect(four.mates[1]!.value!.value).toBeCloseTo(before.values[four.mates[1]!.id]!, 6);
    expect(four.mates[1]!.value!.value).not.toBe(30);
    // Stored values now close the loop on their own.
    const after = solveAssembly(four);
    expect(after.status[four.mates[3]!.id]).toBe("ok");
    near(transformPoint(after.poses.k!, [120, 0, 0]), transformPoint(before.poses.k!, [120, 0, 0]), 1e-6);
  });
});

