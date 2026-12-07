import { beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { createRequire } from "node:module";
import type { CadFeature, CadSketchFeature, PartDoc, SketchConstraint, SketchCurve, SketchPoint } from "@apex/contract";
import { buildPart, exportAssembly, exportPart, initKernel, measureStep, rebuild, sketchInfo } from "../src/cad/kernel";
import { measureVolume } from "replicad";

const require = createRequire(import.meta.url);
const PI = Math.PI;

beforeAll(async () => {
  const entry = require.resolve("replicad-opencascadejs");
  const dir = path.dirname(entry);
  const factory = (await import("replicad-opencascadejs")).default as (o: object) => Promise<unknown>;
  initKernel(await factory({ locateFile: (f: string) => path.join(dir, f), print: () => undefined, printErr: () => undefined }));
}, 60_000);

/* ---- tiny sketch builder ---- */
class Sk {
  points: SketchPoint[] = []; curves: SketchCurve[] = []; constraints: SketchConstraint[] = []; n = 0;
  constructor(public id: string, public plane: CadSketchFeature["plane"] = { kind: "std", name: "Top" }) {}
  p(x: number, y: number, construction = false) { const id = `${this.id}p${this.n++}`; this.points.push({ id, x, y, construction }); return id; }
  line(a: string, b: string, construction = false) { const id = `${this.id}c${this.n++}`; this.curves.push({ id, type: "line", a, b, construction }); return id; }
  arc(c: string, a: string, b: string) { const id = `${this.id}c${this.n++}`; this.curves.push({ id, type: "arc", c, a, b }); return id; }
  circle(x: number, y: number, r: number) { const c = this.p(x, y); const id = `${this.id}c${this.n++}`; this.curves.push({ id, type: "circle", c, r }); return id; }
  rect(x0: number, y0: number, x1: number, y1: number) {
    const a = this.p(x0, y0), b = this.p(x1, y0), c = this.p(x1, y1), d = this.p(x0, y1);
    return [this.line(a, b), this.line(b, c), this.line(c, d), this.line(d, a)];
  }
  done(): CadSketchFeature { return { id: this.id, name: this.id, type: "sketch", plane: this.plane, points: this.points, curves: this.curves, constraints: this.constraints }; }
}
const part = (features: CadFeature[], extra: Partial<PartDoc> = {}): PartDoc => ({ id: "part", name: "Test part", units: "mm", features, ...extra });
const extrude = (id: string, sketch: string, depth: number, op: "new" | "add" | "remove" | "intersect" = "new", extra: object = {}): CadFeature =>
  ({ id, name: id, type: "extrude", sketch, depth, end: "blind", op, ...extra }) as CadFeature;
const vol = (p: PartDoc) => { const b = buildPart(p); expect(b.errors).toEqual({}); return b.bodies.reduce((s, x) => s + measureVolume(x.shape), 0); };
const block = () => { const s = new Sk("s1"); s.rect(-25, -15, 25, 15); return s.done(); };

describe("CAD kernel: reference parts", () => {
  it("extrudes a 50×30×10 block exactly", () => {
    const p = part([block(), extrude("e1", "s1", 10)]);
    expect(vol(p)).toBeCloseTo(15000, 6);
    const r = rebuild(p);
    expect(r.bodies).toHaveLength(1);
    expect(r.bodies[0]!.bbox.min).toEqual([-25, -15, 0]);
    expect(r.bodies[0]!.bbox.max).toEqual([25, 15, 10]);
    expect(r.bodies[0]!.faces).toHaveLength(6);
    expect(r.bodies[0]!.edges).toHaveLength(12);
    expect(r.bodies[0]!.faces.filter((f) => f.plane)).toHaveLength(6);
    const top = r.bodies[0]!.faces.find((f) => f.normal[2] > 0.99)!;
    top.center.forEach((v, i) => expect(v).toBeCloseTo([0, 0, 10][i]!, 9));
    expect(r.bodies[0]!.edges.some((e) => Math.abs(e.mid[0] - 0) < 1e-9 && Math.abs(e.mid[1] - 15) < 1e-9 && Math.abs(e.mid[2] - 10) < 1e-9)).toBe(true);
  });

  it("drills a Ø8 through hole and fillets the four vertical edges at 2 mm", () => {
    const h = new Sk("s2", { kind: "std", name: "Top", offset: 10 }); h.p(0, 0);
    const corners = [[25, 15], [-25, 15], [-25, -15], [25, -15]].map(([x, y]) => ({ p: [x!, y!, 5] as [number, number, number] }));
    const p = part([block(), extrude("e1", "s1", 10), h.done(),
      { id: "h1", name: "Hole", type: "hole", sketch: "s2", style: "simple", diameter: 8, end: "throughAll", depth: 0 },
      { id: "f1", name: "Fillet", type: "fillet", edges: corners, radius: 2 }]);
    expect(vol(p)).toBeCloseTo(15000 - PI * 16 * 10 - 4 * (1 - PI / 4) * 4 * 10, 4);
    // Meshing must cope with cylindrical faces (their centre lies off the surface).
    const r = rebuild(p);
    expect(r.bodies[0]!.faces.some((f) => !f.plane)).toBe(true);
    expect(r.bodies[0]!.volume).toBeCloseTo(15000 - PI * 16 * 10 - 4 * (1 - PI / 4) * 4 * 10, 4);
  });

  it("counterbore and countersink remove the right volume", () => {
    const h = new Sk("s2", { kind: "std", name: "Top", offset: 10 }); h.p(0, 0);
    const cb = part([block(), extrude("e1", "s1", 10), h.done(),
      { id: "h1", name: "Hole", type: "hole", sketch: "s2", style: "counterbore", diameter: 6, end: "throughAll", depth: 0, cbDiameter: 10, cbDepth: 3 }]);
    expect(vol(cb)).toBeCloseTo(15000 - PI * 9 * 7 - PI * 25 * 3, 4);
    const cs = part([block(), extrude("e1", "s1", 10), h.done(),
      { id: "h1", name: "Hole", type: "hole", sketch: "s2", style: "countersink", diameter: 6, end: "throughAll", depth: 0, csDiameter: 12, csAngle: 90 }]);
    // Hole cylinder plus the cone frustum outside it: cone r 6 h 6, minus the part of it inside the cylinder.
    const cone = (r: number, hh: number) => PI * r * r * hh / 3;
    const removed = PI * 9 * 10 + (cone(6, 6) - cone(3, 3) - PI * 9 * 3);
    expect(vol(cs)).toBeCloseTo(15000 - removed, 3);
  });

  it("drills into the material from a sketch below the part, or the way it's told", () => {
    const h = new Sk("s2"); h.p(0, 0); // Top plane at z = 0, the block sits above it
    const auto = part([block(), extrude("e1", "s1", 10), h.done(), { id: "h1", name: "Hole", type: "hole", sketch: "s2", style: "simple", diameter: 4, end: "blind", depth: 5 }]);
    expect(vol(auto)).toBeCloseTo(15000 - PI * 4 * 5, 4);
    const away = part([block(), extrude("e1", "s1", 10), h.done(), { id: "h1", name: "Hole", type: "hole", sketch: "s2", style: "simple", diameter: 4, end: "blind", depth: 5, flip: false }]);
    expect(vol(away)).toBeCloseTo(15000, 6);
    const cs = part([block(), extrude("e1", "s1", 10), h.done(), { id: "h1", name: "Hole", type: "hole", sketch: "s2", style: "countersink", diameter: 6, end: "throughAll", depth: 0, csDiameter: 12, csAngle: 90 }]);
    const cone = (r: number, hh: number) => PI * r * r * hh / 3;
    expect(vol(cs)).toBeCloseTo(15000 - (PI * 9 * 10 + (cone(6, 6) - cone(3, 3) - PI * 9 * 3)), 3);
  });

  it("chamfers an edge", () => {
    const p = part([block(), extrude("e1", "s1", 10), { id: "c1", name: "Chamfer", type: "chamfer", edges: [{ p: [0, 15, 10] }], distance: 1 }]);
    expect(vol(p)).toBeCloseTo(15000 - 0.5 * 50, 6);
  });

  it("shells a 20 mm cube open at the top with 2 mm walls", () => {
    const s = new Sk("s1"); s.rect(-10, -10, 10, 10);
    const p = part([s.done(), extrude("e1", "s1", 20), { id: "sh", name: "Shell", type: "shell", faces: [{ p: [0, 0, 20], n: [0, 0, 1] }], thickness: 2 }]);
    expect(vol(p)).toBeCloseTo(8000 - 16 * 16 * 18, 3);
  });

  it("revolves a profile around a construction axis into a tube", () => {
    const s = new Sk("s1", { kind: "std", name: "Front" });
    const ax = s.line(s.p(0, -5, true), s.p(0, 30, true), true);
    s.rect(10, 0, 15, 20);
    const p = part([s.done(), { id: "r1", name: "Revolve", type: "revolve", sketch: "s1", axis: ax, angle: 360, op: "new" }]);
    expect(vol(p)).toBeCloseTo(PI * (225 - 100) * 20, 3);
    const half = part([s.done(), { id: "r1", name: "Revolve", type: "revolve", sketch: "s1", axis: ax, angle: 180, op: "new" }]);
    expect(vol(half)).toBeCloseTo(PI * (225 - 100) * 10, 3);
  });

  it("finds regions with holes and arc loops (washer, slot)", () => {
    const w = new Sk("s1"); w.circle(0, 0, 10); w.circle(0, 0, 4);
    const info = sketchInfo(w.done());
    expect(info.regions).toHaveLength(1);
    expect(info.regions[0]!.area).toBeCloseTo(PI * 84, 1);
    expect(vol(part([w.done(), extrude("e1", "s1", 5)]))).toBeCloseTo(PI * 84 * 5, 4);

    const s = new Sk("s1"); // 40 long slot, width 10: two lines and two half circles
    const a = s.p(-20, -5), b = s.p(20, -5), c = s.p(20, 5), d = s.p(-20, 5), cr = s.p(20, 0), cl = s.p(-20, 0);
    s.line(a, b); s.arc(cr, b, c); s.line(c, d); s.arc(cl, d, a);
    expect(vol(part([s.done(), extrude("e1", "s1", 2)]))).toBeCloseTo((40 * 10 + PI * 25) * 2, 4);
  });

  it("symmetric and flipped extrudes, add and remove ops", () => {
    const sym = part([block(), extrude("e1", "s1", 10, "new", { end: "symmetric" })]);
    const r = rebuild(sym); expect(r.bodies[0]!.bbox.min[2]).toBeCloseTo(-5, 9); expect(r.bodies[0]!.bbox.max[2]).toBeCloseTo(5, 9);
    const boss = new Sk("s2", { kind: "std", name: "Top", offset: 10 }); boss.circle(0, 0, 5);
    const pocket = new Sk("s3", { kind: "std", name: "Top", offset: 10 }); pocket.rect(10, -5, 20, 5);
    const p = part([block(), extrude("e1", "s1", 10), boss.done(), extrude("e2", "s2", 5, "add"), pocket.done(), extrude("e3", "s3", 4, "remove", { flip: true })]);
    const b = buildPart(p); expect(b.errors).toEqual({}); expect(b.bodies).toHaveLength(1);
    expect(measureVolume(b.bodies[0]!.shape)).toBeCloseTo(15000 + PI * 25 * 5 - 100 * 4, 4);
  });

  it("linear and circular patterns repeat a cut", () => {
    const h = new Sk("s2", { kind: "std", name: "Top", offset: 10 }); h.p(-15, 0);
    const lin = part([block(), extrude("e1", "s1", 10), h.done(),
      { id: "h1", name: "Hole", type: "hole", sketch: "s2", style: "simple", diameter: 4, end: "throughAll", depth: 0 },
      { id: "pt", name: "Pattern", type: "pattern", kind: "linear", features: ["h1"], count: 4, direction: [1, 0, 0], spacing: 10 }]);
    expect(vol(lin)).toBeCloseTo(15000 - 4 * PI * 4 * 10, 4);
    const disc = new Sk("s1"); disc.circle(0, 0, 30);
    const hc = new Sk("s2", { kind: "std", name: "Top", offset: 5 }); hc.p(20, 0);
    const circ = part([disc.done(), extrude("e1", "s1", 5), hc.done(),
      { id: "h1", name: "Hole", type: "hole", sketch: "s2", style: "simple", diameter: 4, end: "throughAll", depth: 0 },
      { id: "pt", name: "Pattern", type: "pattern", kind: "circular", features: ["h1"], count: 6, axis: { origin: [0, 0, 0], dir: [0, 0, 1] }, angle: 360 }]);
    expect(vol(circ)).toBeCloseTo(PI * 900 * 5 - 6 * PI * 4 * 5, 3);
    expect(rebuild(circ).bodies).toHaveLength(1);
    expect(rebuild(lin).bodies[0]!.edges.length).toBeGreaterThan(12);
  });

  it("records a failing feature and keeps building the rest; rollback stops early", () => {
    const pocket = new Sk("s0"); pocket.rect(0, 0, 5, 5);
    const p = part([pocket.done(), extrude("bad", "s0", 3, "remove"), block(), extrude("e1", "s1", 10)]);
    const b = buildPart(p);
    expect(Object.keys(b.errors)).toEqual(["bad"]);
    expect(measureVolume(b.bodies[0]!.shape)).toBeCloseTo(15000, 6);
    const rb = buildPart({ ...p, rollback: 3 });
    expect(rb.bodies).toHaveLength(0);
    const open = new Sk("s9"); open.line(open.p(0, 0), open.p(10, 0));
    const o = buildPart(part([open.done(), extrude("e9", "s9", 5)]));
    expect(o.errors.e9).toMatch(/closed region/);
  });
});

describe("CAD export", () => {
  const ref = () => {
    const h = new Sk("s2", { kind: "std", name: "Top", offset: 10 }); h.p(0, 0);
    return part([block(), extrude("e1", "s1", 10), h.done(),
      { id: "h1", name: "Hole", type: "hole", sketch: "s2", style: "simple", diameter: 8, end: "throughAll", depth: 0 },
      { id: "f1", name: "Fillet", type: "fillet", edges: [{ p: [25, 15, 5] }, { p: [-25, 15, 5] }, { p: [-25, -15, 5] }, { p: [25, -15, 5] }], radius: 2 }], { color: "#3366aa" });
  };

  it("STEP round-trips with identical volume and bounding box (mm and inch files)", async () => {
    const p = ref(); const v = vol(p);
    for (const unit of ["mm", "in"] as const) {
      const step = await exportPart(p, "step", { unit });
      const text = new TextDecoder().decode(step.slice(0, 4000));
      expect(text).toContain("ISO-10303-21");
      const m = await measureStep(step);
      expect(m.solids).toBe(1);
      expect(Math.abs(m.volume - v) / v).toBeLessThan(1e-6);
      expect(m.bbox.min[0]).toBeCloseTo(-25, 5); expect(m.bbox.max[1]).toBeCloseTo(15, 5); expect(m.bbox.max[2]).toBeCloseTo(10, 5);
    }
  });

  it("writes a binary STL with the right triangle count field", async () => {
    const stl = await exportPart(ref(), "stl", { tolerance: 0.01 });
    const n = new DataView(stl.buffer, stl.byteOffset).getUint32(80, true);
    expect(stl.byteLength).toBe(84 + n * 50);
    expect(n).toBeGreaterThan(100);
  });

  it("refuses to export a part with failing features", async () => {
    const pocket = new Sk("s0"); pocket.rect(0, 0, 5, 5);
    await expect(exportPart(part([pocket.done(), extrude("bad", "s0", 3, "remove"), block(), extrude("e1", "s1", 10)]), "step")).rejects.toThrow(/Fix the failing/);
  });
});

describe("CAD kernel: assembly export", () => {
  it("places each instance, keeps one named product per instance, and reads back exactly", async () => {
    const { solveAssembly } = await import("@apex/contract");
    const base = part([block(), extrude("e1", "s1", 10)], { id: "base", name: "Base" });
    const armSk = new Sk("a1"); armSk.rect(0, -5, 40, 5);
    const arm = part([armSk.done(), extrude("e2", "a1", 4)], { id: "arm", name: "Arm", color: "#ff8c42" });
    // Arm pinned to the base's top centre by a revolute mate at 90°.
    const sol = solveAssembly({
      instances: [
        { id: "i1", partId: "base", name: "Base", pose: { p: [0, 0, 0], q: [0, 0, 0, 1] }, fixed: true },
        { id: "i2", partId: "arm", name: "Arm", pose: { p: [0, 0, 0], q: [0, 0, 0, 1] } },
      ],
      mates: [{ id: "m", name: "Pin", type: "revolute", flip: true, value: { value: 90 },
        a: { instance: "i1", connector: { origin: [0, 0, 10], z: [0, 0, 1], x: [1, 0, 0] } },
        b: { instance: "i2", connector: { origin: [0, 0, 0], z: [0, 0, -1], x: [1, 0, 0] } } }],
    });
    // Flip puts the arm's bottom (connector Z down) face to face with the base's top; the
    // connectors' X axes then differ by the 90° value, so the arm (along its X) points along +Y.
    const items = [{ part: base, name: "Base", pose: sol.poses.i1! }, { part: arm, name: "Arm", pose: sol.poses.i2! }];
    const step = await exportAssembly(items, "step");
    const m = await measureStep(step);
    expect(m.solids).toBe(2);
    expect(m.volume).toBeCloseTo(15000 + 40 * 10 * 4, 4);
    // Arm: 40 long along its X, which now lies along assembly ±Y; sits on z 10..14.
    expect(m.bbox.max[2]).toBeCloseTo(14, 6);
    expect(m.bbox.max[1]).toBeCloseTo(40, 6);
    expect(m.bbox.min[1]).toBeCloseTo(-15, 6);
    // The names survive as nodes for the 3D import.
    const occt = await ((await import("occt-import-js")) as unknown as { default: () => Promise<{ ReadStepFile(d: Uint8Array, p: null): unknown }> }).default();
    const res = occt.ReadStepFile(step, null) as { success: boolean; root: { name: string; children: { name: string; meshes: number[] }[] } };
    expect(res.success).toBe(true);
    const names: string[] = [];
    const walk = (n: { name: string; children?: { name: string }[] }) => { names.push(n.name); for (const c of (n.children ?? []) as never[]) walk(c); };
    walk(res.root);
    // Products sit directly under the root, so the importer makes one group per instance.
    expect(res.root.children.map((c) => c.name).sort()).toEqual(["Arm", "Base"]);
    expect(names).toContain("Base"); expect(names).toContain("Arm");
    // STL merges into one mesh.
    const stl = await exportAssembly(items, "stl");
    expect(new DataView(stl.buffer, stl.byteOffset).getUint32(80, true)).toBeGreaterThan(12);
  });
});

describe("CAD kernel: real parts (Onshape-style workflows)", () => {
  const roundTrip = async (p: PartDoc) => {
    const b = buildPart(p); expect(b.errors).toEqual({}); expect(b.bodies).toHaveLength(1);
    const v = measureVolume(b.bodies[0]!.shape);
    const m = await measureStep(await exportPart(p, "step"));
    expect(m.solids).toBe(1); expect(Math.abs(m.volume - v) / v).toBeLessThan(1e-6);
    expect(rebuild(p).bodies[0]!.faces.length).toBeGreaterThan(6);
    return v;
  };

  it("L-bracket: L profile on Front, symmetric extrude, inner bend fillet, slotted and counterbored holes", async () => {
    const s = new Sk("s1", { kind: "std", name: "Front" }); // 50 base × 40 upright, 5 thick
    const q = [[0, 0], [50, 0], [50, 5], [5, 5], [5, 40], [0, 40]].map(([x, y]) => s.p(x!, y!));
    q.forEach((id, i) => s.line(id, q[(i + 1) % q.length]!));
    const base = new Sk("s2", { kind: "std", name: "Top", offset: 5 });
    const a = base.p(22, -6), b = base.p(38, -6), c = base.p(38, 6), d = base.p(22, 6), cr = base.p(38, 0), cl = base.p(22, 0); // slot 16 long, 12 wide
    base.line(a, b); base.arc(cr, b, c); base.line(c, d); base.arc(cl, d, a);
    const up = new Sk("s3", { kind: "frame", plane: { origin: [5, 0, 25], normal: [1, 0, 0], xDir: [0, 1, 0] } }); up.p(-10, 0); // y = −10, z = 25 on the upright's inner face
    const v = await roundTrip(part([
      s.done(), extrude("e1", "s1", 40, "new", { end: "symmetric" }),
      { id: "f1", name: "Bend fillet", type: "fillet", edges: [{ p: [5, 0, 5] }], radius: 3 },
      base.done(), extrude("e2", "s2", 0, "remove", { end: "throughAll", flip: true }),
      up.done(), { id: "h1", name: "C'bore", type: "hole", sketch: "s3", style: "counterbore", diameter: 5.5, end: "throughAll", depth: 0, cbDiameter: 10, cbDepth: 2 },
      { id: "p1", name: "Pattern", type: "pattern", kind: "linear", features: ["h1"], count: 2, direction: [0, 1, 0], spacing: 20 },
    ]));
    const plate = (50 * 5 + 35 * 5) * 40, bendFillet = 9 * (1 - PI / 4) * 40, slot = (16 * 12 + PI * 36) * 5, cb = 2 * (PI * 2.75 ** 2 * 3 + PI * 25 * 2);
    expect(v).toBeCloseTo(plate + bendFillet - slot - cb, 3);
  });

  it("flange: revolved hub and disc, 6-hole bolt circle, chamfered rim", async () => {
    const s = new Sk("s1", { kind: "std", name: "Front" });
    const ax = s.line(s.p(0, -1, true), s.p(0, 30, true), true);
    const q = [[10, 0], [50, 0], [50, 8], [20, 8], [20, 25], [10, 25]].map(([x, y]) => s.p(x!, y!));
    q.forEach((id, i) => s.line(id, q[(i + 1) % q.length]!));
    const bc = new Sk("s2", { kind: "std", name: "Top", offset: 8 }); bc.p(35, 0);
    const v = await roundTrip(part([
      s.done(), { id: "r1", name: "Revolve", type: "revolve", sketch: "s1", axis: ax, angle: 360, op: "new" },
      bc.done(), { id: "h1", name: "Bolt hole", type: "hole", sketch: "s2", style: "simple", diameter: 9, end: "throughAll", depth: 0 },
      { id: "p1", name: "Bolt circle", type: "pattern", kind: "circular", features: ["h1"], count: 6, axis: { origin: [0, 0, 0], dir: [0, 0, 1] }, angle: 360 },
      { id: "c1", name: "Rim chamfer", type: "chamfer", edges: [{ p: [50, 0, 8] }], distance: 1 },
    ]));
    const body = PI * (50 ** 2 - 10 ** 2) * 8 + PI * (20 ** 2 - 10 ** 2) * 17;
    const chamfer = 0.5 * 1 * 1 * 2 * PI * (50 - 1 / 3);
    expect(v).toBeCloseTo(body - 6 * PI * 4.5 ** 2 * 8 - chamfer, 2);
  });

  it("stepped shaft with a keyway", async () => {
    const s = new Sk("s1", { kind: "std", name: "Front" });
    const ax = s.line(s.p(0, -1, true), s.p(0, 101, true), true);
    const q = [[0, 0], [10, 0], [10, 40], [7.5, 40], [7.5, 100], [0, 100]].map(([x, y]) => s.p(x!, y!));
    q.forEach((id, i) => s.line(id, q[(i + 1) % q.length]!));
    const k = new Sk("s2", { kind: "frame", plane: { origin: [0, 0, 70], normal: [1, 0, 0], xDir: [0, 1, 0] } }); k.rect(-2.5, -15, 2.5, 15); // 5 wide, 30 long, sketched on a plane through the axis
    const kw = part([
      s.done(), { id: "r1", name: "Shaft", type: "revolve", sketch: "s1", axis: ax, angle: 360, op: "new" },
      k.done(), extrude("e1", "s2", 0, "remove", { end: "throughAll" }),
    ]);
    // The keyway cut goes from the axis plane out through +X: a 5 × 30 slab through half the Ø15 section.
    const b = buildPart(kw); expect(b.errors).toEqual({});
    const v = measureVolume(b.bodies[0]!.shape);
    const shaft = PI * 100 * 40 + PI * 7.5 ** 2 * 60;
    const half = 2 * 7.5 ** 2 * (Math.asin(2.5 / 7.5) / 2 + (2.5 / 7.5) * Math.sqrt(1 - (2.5 / 7.5) ** 2) / 2) * 30; // ∫ chord width over x ∈ [0, 7.5] for |y| ≤ 2.5
    expect(v).toBeCloseTo(shaft - half, 2);
    await roundTrip(kw);
  });
});
