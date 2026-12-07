import { describe, expect, it } from "vitest";
import type { SketchConstraint, SketchCurve, SketchPoint } from "@apex/contract";
import { measure, solveSketch } from "../src/renderer/model/cad-solver";

const pt = (id: string, x: number, y: number): SketchPoint => ({ id, x, y });
const line = (id: string, a: string, b: string): SketchCurve => ({ id, type: "line", a, b });
let k = 0; const c = (o: Record<string, unknown>) => ({ id: `k${k++}`, ...o }) as SketchConstraint;

/** A sloppy hand-drawn rectangle (lines share corner points). */
function rough() {
  const points = [pt("a", 0.3, -0.2), pt("b", 48, 1.1), pt("c", 51, 29), pt("d", -1, 31)];
  const curves = [line("l1", "a", "b"), line("l2", "b", "c"), line("l3", "c", "d"), line("l4", "d", "a")];
  return { points, curves };
}

describe("sketch solver", () => {
  it("squares up a rectangle and reports DOF as constraints are added", () => {
    const g = rough();
    const free = solveSketch({ ...g, constraints: [] });
    expect(free.dof).toBe(8);
    const shape = [c({ type: "horizontal", line: "l1" }), c({ type: "horizontal", line: "l3" }), c({ type: "vertical", line: "l2" }), c({ type: "vertical", line: "l4" })];
    const r1 = solveSketch({ ...g, constraints: shape });
    expect(r1.ok).toBe(true); expect(r1.dof).toBe(4);
    const dims = [c({ type: "distance", a: "l1", value: 50 }), c({ type: "distance", a: "l2", value: 30 }), c({ type: "fixed", p: "a" })];
    const r2 = solveSketch({ ...g, constraints: [...shape, ...dims] });
    expect(r2.ok).toBe(true); expect(r2.dof).toBe(0); expect(r2.free.size).toBe(0);
    const P = Object.fromEntries(r2.points.map((p) => [p.id, p]));
    expect(P.a).toMatchObject({ x: 0.3, y: -0.2 });
    expect(P.c!.x - P.a!.x).toBeCloseTo(50, 9); expect(P.c!.y - P.a!.y).toBeCloseTo(30, 9);
  });

  it("marks free entities and keeps fixed ones still", () => {
    const g = rough();
    const r = solveSketch({ ...g, constraints: [c({ type: "fixed", p: "a" }), c({ type: "fixed", p: "b" })] });
    expect(r.free.has("a")).toBe(false); expect(r.free.has("c")).toBe(true); expect(r.free.has("l1")).toBe(false); expect(r.free.has("l2")).toBe(true);
  });

  it("solves circles, tangency, equal and angles", () => {
    const points = [pt("o", 0, 0), pt("p", 30, 2), pt("q", 0, 20), pt("r", 40, 25)];
    const curves: SketchCurve[] = [{ id: "c1", type: "circle", c: "o", r: 9 }, { id: "c2", type: "circle", c: "p", r: 4 }, line("l1", "q", "r")];
    const cons = [c({ type: "fixed", p: "o" }), c({ type: "diameter", curve: "c1", value: 20 }), c({ type: "equal", a: "c1", b: "c2" }),
      c({ type: "tangent", a: "c1", b: "c2" }), c({ type: "tangent", a: "l1", b: "c1" }), c({ type: "horizontal", line: "l1" })];
    const r = solveSketch({ points, curves, constraints: cons });
    expect(r.ok).toBe(true);
    const P = Object.fromEntries(r.points.map((p) => [p.id, p])); const C = Object.fromEntries(r.curves.map((x) => [x.id, x]));
    expect((C.c1 as { r: number }).r).toBeCloseTo(10, 9); expect((C.c2 as { r: number }).r).toBeCloseTo(10, 9);
    expect(Math.hypot(P.p!.x, P.p!.y)).toBeCloseTo(20, 8);
    expect(P.q!.y).toBeCloseTo(10, 8); expect(P.r!.y).toBeCloseTo(10, 8);

    const lp = [pt("a", 0, 0), pt("b", 10, 0), pt("c", 0, 0.1), pt("d", 7, 6)];
    const ang = solveSketch({ points: lp, curves: [line("m1", "a", "b"), line("m2", "c", "d")], constraints: [c({ type: "fixed", p: "a" }), c({ type: "fixed", p: "b" }), c({ type: "coincident", a: "a", b: "c" }), c({ type: "angle", a: "m1", b: "m2", value: 30 })] });
    expect(ang.ok).toBe(true);
    const D = ang.points.find((p) => p.id === "d")!; expect(Math.atan2(D.y, D.x) * 180 / Math.PI).toBeCloseTo(30, 7);
  });

  it("keeps arcs consistent and puts points on curves and midpoints", () => {
    const points = [pt("c", 0, 0), pt("a", 10, 0), pt("b", 0, 9), pt("m", 3, 4), pt("s", 0, 0.5), pt("t", 20, 1)];
    const curves: SketchCurve[] = [{ id: "arc", type: "arc", c: "c", a: "a", b: "b" }, line("l", "s", "t")];
    const r = solveSketch({ points, curves, constraints: [c({ type: "fixed", p: "c" }), c({ type: "fixed", p: "a" }), c({ type: "pointOnCurve", p: "m", curve: "arc" }), c({ type: "midpoint", p: "m", line: "l" })] });
    expect(r.ok).toBe(true);
    const P = Object.fromEntries(r.points.map((p) => [p.id, p]));
    expect(Math.hypot(P.b!.x, P.b!.y)).toBeCloseTo(10, 8);
    expect(Math.hypot(P.m!.x, P.m!.y)).toBeCloseTo(10, 8);
    expect((P.s!.x + P.t!.x) / 2).toBeCloseTo(P.m!.x, 8);
  });

  it("reports conflicting constraints instead of pretending", () => {
    const g = rough();
    const r = solveSketch({ ...g, constraints: [c({ type: "horizontal", line: "l1" }), c({ type: "vertical", line: "l1" }), c({ type: "distance", a: "l1", value: 10 })] });
    expect(r.ok).toBe(false); expect(r.conflicts.length).toBeGreaterThan(0);
  });

  it("drags a point while respecting constraints", () => {
    const g = rough();
    const cons = [c({ type: "horizontal", line: "l1" }), c({ type: "fixed", p: "a" })];
    const r = solveSketch({ ...g, constraints: cons }, { drag: { id: "b", x: 70, y: 12 }, skipAnalysis: true });
    expect(r.ok).toBe(true);
    const B = r.points.find((p) => p.id === "b")!; expect(B.y).toBeCloseTo(-0.2, 8); expect(B.x).toBeCloseTo(70, 1);
  });

  it("measures current sizes for new dimensions", () => {
    const g = rough();
    expect(measure({ ...g, constraints: [] }, { type: "distance", a: "l1" })).toBeCloseTo(Math.hypot(47.7, 1.3), 9);
    expect(measure({ ...g, constraints: [] }, { type: "angle", a: "l1", b: "l2" })).toBeGreaterThan(80);
  });
});
