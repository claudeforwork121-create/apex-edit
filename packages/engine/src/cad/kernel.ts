/**
 * CAD kernel: rebuilds a Part Studio feature history on OpenCascade (via replicad).
 * Runs in a worker in the app and directly in Node for tests. All lengths mm, angles degrees.
 */
import * as R from "replicad";
import { quatToAxisAngle } from "@apex/contract";
import type {
  CadAssemblyItem, CadBuildResult, CadExportOptions, CadFeature, CadMeshBody, CadPlane, CadPlaneRef, CadSketchFeature,
  CadSketchInfo, CadOp, PartDoc, SketchCurve, Vec3,
} from "@apex/contract";

type Shape3D = R.Shape3D;
type P2 = [number, number];

let ready = false;
/** Hand the initialised OpenCascade instance to replicad (once). */
export function initKernel(oc: unknown): void {
  R.setOC(oc as Parameters<typeof R.setOC>[0]);
  ready = true;
}
export const kernelReady = (): boolean => ready;

/* ---------------- vector helpers ---------------- */

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const norm = (a: Vec3): Vec3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** Standard planes, Onshape convention (Z up): Top = XY, Front = XZ (normal −Y), Right = YZ (normal +X). */
export function resolvePlane(ref: CadPlaneRef): CadPlane {
  if (ref.kind === "frame") {
    const n = norm(ref.plane.normal);
    const x = norm(sub(ref.plane.xDir, mul(n, dot(ref.plane.xDir, n))));
    return { origin: ref.plane.origin, normal: n, xDir: x };
  }
  const base: Record<string, CadPlane> = {
    Top: { origin: [0, 0, 0], normal: [0, 0, 1], xDir: [1, 0, 0] },
    Front: { origin: [0, 0, 0], normal: [0, -1, 0], xDir: [1, 0, 0] },
    Right: { origin: [0, 0, 0], normal: [1, 0, 0], xDir: [0, 1, 0] },
  };
  const p = base[ref.name]!;
  return ref.offset ? { ...p, origin: mul(p.normal, ref.offset) } : p;
}
const yDirOf = (p: CadPlane): Vec3 => cross(p.normal, p.xDir);
export const toWorld = (p: CadPlane, x: number, y: number): Vec3 => add(p.origin, add(mul(p.xDir, x), mul(yDirOf(p), y)));
const rPlane = (p: CadPlane): R.Plane => new R.Plane(p.origin, p.xDir, p.normal);

/* ---------------- sketch regions ---------------- */

interface LoopEdge { curve: SketchCurve; from: string; to: string }
interface Loop { edges: LoopEdge[]; circle?: SketchCurve; poly: P2[]; area: number }

const polyArea = (pts: P2[]): number => {
  let a = 0;
  for (let i = 0; i < pts.length; i++) { const p = pts[i]!, q = pts[(i + 1) % pts.length]!; a += p[0] * q[1] - q[0] * p[1]; }
  return a / 2;
};
const inPoly = (pt: P2, poly: P2[]): boolean => {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!, b = poly[j]!;
    if ((a[1] > pt[1]) !== (b[1] > pt[1]) && pt[0] < ((b[0] - a[0]) * (pt[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
};
const centroid = (poly: P2[]): P2 => {
  let cx = 0, cy = 0, a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!, q = poly[(i + 1) % poly.length]!; const f = p[0] * q[1] - q[0] * p[1];
    a += f; cx += (p[0] + q[0]) * f; cy += (p[1] + q[1]) * f;
  }
  return a ? [cx / (3 * a), cy / (3 * a)] : poly[0] ?? [0, 0];
};

/** Counter-clockwise sweep from a to b around c, radians in (0, 2π]. */
function arcSweep(c: P2, a: P2, b: P2): number {
  const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]), a1 = Math.atan2(b[1] - c[1], b[0] - c[0]);
  let s = a1 - a0; while (s <= 1e-12) s += 2 * Math.PI; return s;
}
function arcPoint(c: P2, a: P2, t: number, sweep: number): P2 {
  const r = Math.hypot(a[0] - c[0], a[1] - c[1]); const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]) + sweep * t;
  return [c[0] + r * Math.cos(a0), c[1] + r * Math.sin(a0)];
}

interface Analysed { loops: Loop[]; regions: { outer: Loop; holes: Loop[] }[]; openCurves: string[]; pt: (id: string) => P2 }

/** Find closed loops (merging coincident endpoints) and nest them into regions (outer minus holes). */
export function analyseSketch(sk: CadSketchFeature): Analysed {
  const pts = new Map(sk.points.map((p) => [p.id, [p.x, p.y] as P2]));
  const pt = (id: string): P2 => { const p = pts.get(id); if (!p) throw new Error(`Sketch point ${id} is missing`); return p; };
  // Union coincident points (explicit constraints, or same position) into one node.
  const parent = new Map<string, string>();
  const find = (a: string): string => { let r = a; while (parent.get(r) && parent.get(r) !== r) r = parent.get(r)!; parent.set(a, r); return r; };
  const unite = (a: string, b: string) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  for (const p of sk.points) parent.set(p.id, p.id);
  for (const c of sk.constraints) if (c.type === "coincident" && pts.has(c.a) && pts.has(c.b)) unite(c.a, c.b);
  const byPos = new Map<string, string>();
  for (const p of sk.points) { const k = `${Math.round(p.x * 1e5)},${Math.round(p.y * 1e5)}`; const o = byPos.get(k); if (o) unite(p.id, o); else byPos.set(k, p.id); }

  const curves = sk.curves.filter((c) => !c.construction);
  const loops: Loop[] = [];
  const open: string[] = [];
  const adj = new Map<string, LoopEdge[]>();
  for (const c of curves) {
    if (c.type === "circle") {
      const cc = pt(c.c); const n = 96; const poly: P2[] = [];
      for (let i = 0; i < n; i++) poly.push([cc[0] + c.r * Math.cos((2 * Math.PI * i) / n), cc[1] + c.r * Math.sin((2 * Math.PI * i) / n)]);
      loops.push({ edges: [], circle: c, poly, area: Math.PI * c.r * c.r });
      continue;
    }
    const e: LoopEdge = { curve: c, from: find(c.a), to: find(c.b) };
    if (e.from === e.to) { open.push(c.id); continue; }
    for (const n of [e.from, e.to]) { const l = adj.get(n) ?? []; l.push(e); adj.set(n, l); }
  }
  const used = new Set<LoopEdge>();
  // Trace components; a component is a loop only when every node has degree 2.
  for (const list of adj.values()) {
    for (const first of list) {
      if (used.has(first)) continue;
      const comp: LoopEdge[] = []; const stack = [first]; const nodes = new Set<string>();
      while (stack.length) {
        const e = stack.pop()!; if (used.has(e)) continue; used.add(e); comp.push(e);
        for (const n of [e.from, e.to]) { nodes.add(n); for (const o of adj.get(n) ?? []) if (!used.has(o)) stack.push(o); }
      }
      if ([...nodes].some((n) => (adj.get(n)?.length ?? 0) !== 2)) { open.push(...comp.map((e) => e.curve.id)); continue; }
      // Order the edges head to tail.
      const ordered: LoopEdge[] = []; let node = comp[0]!.from; const left = new Set(comp);
      while (left.size) {
        const e = [...left].find((x) => x.from === node || x.to === node)!; left.delete(e);
        const fwd = e.from === node; ordered.push(fwd ? e : { curve: e.curve, from: e.to, to: e.from }); node = fwd ? e.to : e.from;
      }
      const poly: P2[] = [];
      for (const e of ordered) {
        const c = e.curve;
        if (c.type === "line") { poly.push(pt(e.from === find(c.a) ? c.a : c.b)); continue; }
        if (c.type !== "arc") continue;
        const cc = pt(c.c), a = pt(c.a), b = pt(c.b); const sw = arcSweep(cc, a, b); const n = Math.max(4, Math.ceil(sw / (Math.PI / 32)));
        const fwd = e.from === find(c.a);
        for (let i = 0; i < n; i++) poly.push(arcPoint(cc, a, fwd ? i / n : 1 - i / n, sw));
      }
      loops.push({ edges: ordered, poly, area: Math.abs(polyArea(poly)) });
    }
  }
  // Nesting depth: how many other loops contain this one.
  const depth = loops.map((l, i) => loops.filter((o, j) => j !== i && o.area > l.area && inPoly(l.poly[0]!, o.poly) && inPoly(centroid(l.poly), o.poly)).length);
  const regions: { outer: Loop; holes: Loop[] }[] = [];
  loops.forEach((l, i) => {
    if (depth[i]! % 2) return;
    const holes = loops.filter((h, j) => depth[j] === depth[i]! + 1 && h.area < l.area && inPoly(h.poly[0]!, l.poly));
    regions.push({ outer: l, holes });
  });
  return { loops, regions, openCurves: open, pt };
}

function loopDrawing(l: Loop, an: Analysed): R.Drawing {
  if (l.circle && l.circle.type === "circle") { const c = an.pt(l.circle.c); return R.drawCircle(l.circle.r).translate(c[0], c[1]); }
  const startPt = (e: LoopEdge): P2 => {
    const c = e.curve; if (c.type === "circle") throw new Error("circle in loop");
    return an.pt(rootIs(an, c.a, e.from) ? c.a : c.b);
  };
  let pen = R.draw(startPt(l.edges[0]!));
  for (const e of l.edges) {
    const c = e.curve;
    if (c.type === "circle") continue;
    const fwd = rootIs(an, c.a, e.from);
    const end = an.pt(fwd ? c.b : c.a);
    if (c.type === "line") pen = pen.lineTo(end);
    else { const cc = an.pt(c.c), a = an.pt(c.a), b = an.pt(c.b); const mid = arcPoint(cc, a, 0.5, arcSweep(cc, a, b)); pen = pen.threePointsArcTo(end, mid); }
  }
  return pen.close();
}
// Merged node ids are union-find roots; recompute membership by position (exact after solve).
function rootIs(an: Analysed, pointId: string, node: string): boolean {
  if (pointId === node) return true;
  const a = an.pt(pointId); try { const b = an.pt(node); return Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-5; } catch { return false; }
}

function regionDrawing(r: { outer: Loop; holes: Loop[] }, an: Analysed): R.Drawing {
  let d = loopDrawing(r.outer, an);
  for (const h of r.holes) d = d.cut(loopDrawing(h, an));
  return d;
}

export function sketchInfo(sk: CadSketchFeature): CadSketchInfo {
  const an = analyseSketch(sk);
  return {
    plane: resolvePlane(sk.plane),
    openCurves: an.openCurves,
    regions: an.regions.map((r) => ({
      area: r.outer.area - r.holes.reduce((s, h) => s + h.area, 0),
      centroid: centroid(r.outer.poly),
      outline: r.outer.poly,
    })),
  };
}

/* ---------------- rebuild ---------------- */

interface Body { id: string; feature: string; shape: Shape3D }
interface Tool { shape: Shape3D; op: CadOp }

const THROUGH = 10_000; // mm; "through all" tools are this long

function bboxOverlap(a: Shape3D, b: Shape3D): boolean {
  const A = a.boundingBox.bounds, B = b.boundingBox.bounds; const e = 1e-6;
  return A[0][0] <= B[1][0] + e && B[0][0] <= A[1][0] + e && A[0][1] <= B[1][1] + e && B[0][1] <= A[1][1] + e && A[0][2] <= B[1][2] + e && B[0][2] <= A[1][2] + e;
}

function applyOp(bodies: Body[], tool: Shape3D, op: CadOp, featureId: string): Body[] {
  if (op === "new" || (op === "add" && !bodies.length)) return [...bodies, { id: `${featureId}:${bodies.length}`, feature: featureId, shape: tool }];
  if (op === "add") {
    const hit = bodies.filter((b) => bboxOverlap(b.shape, tool));
    if (!hit.length) return [...bodies, { id: `${featureId}:${bodies.length}`, feature: featureId, shape: tool }];
    let merged = tool; for (const b of hit) merged = b.shape.fuse(merged);
    const keep = bodies.filter((b) => !hit.includes(b));
    return [...keep, { ...hit[0]!, shape: merged }];
  }
  if (!bodies.length) throw new Error(op === "remove" ? "Nothing to remove from yet" : "Nothing to intersect with yet");
  return bodies.map((b) => {
    if (!bboxOverlap(b.shape, tool)) return op === "intersect" ? null : b;
    const s = op === "remove" ? b.shape.cut(tool) : b.shape.intersect(tool) as Shape3D;
    return R.measureVolume(s) > 1e-9 ? { ...b, shape: s } : null;
  }).filter((b): b is Body => !!b);
}

function regionSketches(sk: CadSketchFeature, regions?: number[]) {
  const an = analyseSketch(sk);
  if (!an.regions.length) throw new Error(an.openCurves.length ? "The sketch has no closed region (some curves don't connect)" : "The sketch has no closed region");
  const pick = regions?.length ? regions.map((i) => an.regions[i]).filter((r): r is NonNullable<typeof r> => !!r) : an.regions;
  if (!pick.length) throw new Error("The selected regions no longer exist in the sketch");
  return { an, drawings: pick.map((r) => regionDrawing(r, an)) };
}

function extrudeTool(sk: CadSketchFeature, f: Extract<CadFeature, { type: "extrude" }>): Shape3D {
  const plane = resolvePlane(sk.plane);
  const { drawings } = regionSketches(sk, f.regions);
  const depth = f.end === "throughAll" ? THROUGH : f.depth;
  if (!(depth > 0)) throw new Error("Depth must be greater than zero");
  const dir: Vec3 = f.flip ? mul(plane.normal, -1) : plane.normal;
  let out: Shape3D | null = null;
  for (const d of drawings) {
    const sketch = d.sketchOnPlane(rPlane(plane)) as R.Sketch;
    let solid = sketch.extrude(depth, { extrusionDirection: dir });
    if (f.end === "symmetric") solid = solid.translate(...mul(dir, -depth / 2));
    out = out ? out.fuse(solid) : solid;
  }
  return out!;
}

function revolveTool(sk: CadSketchFeature, f: Extract<CadFeature, { type: "revolve" }>): Shape3D {
  const plane = resolvePlane(sk.plane);
  const axis = sk.curves.find((c) => c.id === f.axis);
  if (!axis || axis.type !== "line") throw new Error("Pick a sketch line as the revolve axis");
  const pts = new Map(sk.points.map((p) => [p.id, p]));
  const a = pts.get(axis.a)!, b = pts.get(axis.b)!;
  const o = toWorld(plane, a.x, a.y); let d = norm(sub(toWorld(plane, b.x, b.y), o)); if (f.flip) d = mul(d, -1);
  const angle = Math.min(360, Math.max(0.01, f.angle));
  const sketchNoAxis: CadSketchFeature = { ...sk, curves: sk.curves.filter((c) => c.id !== f.axis) };
  const { drawings } = regionSketches(sketchNoAxis, f.regions);
  let out: Shape3D | null = null;
  for (const dr of drawings) {
    const s = (dr.sketchOnPlane(rPlane(plane)) as R.Sketch).revolve(d, { origin: o, angle });
    out = out ? out.fuse(s) : s;
  }
  return out!;
}

function holeTool(sk: CadSketchFeature, f: Extract<CadFeature, { type: "hole" }>, bodies: Body[] = []): Shape3D {
  const plane = resolvePlane(sk.plane);
  const usedByCurve = new Set(sk.curves.flatMap((c) => c.type === "circle" ? [c.c] : c.type === "arc" ? [c.a, c.b, c.c] : [c.a, c.b]));
  const centres = f.points?.length
    ? sk.points.filter((p) => f.points!.includes(p.id))
    : sk.points.filter((p) => !p.construction && !usedByCurve.has(p.id));
  if (!centres.length) throw new Error("Add sketch points where the holes go");
  if (!(f.diameter > 0)) throw new Error("Hole diameter must be greater than zero");
  let down = mul(plane.normal, -1);
  if (f.flip) down = plane.normal;
  else if (f.flip === undefined && bodies.length) {
    // Drill into the material: probe a short cylinder on each side of the first hole centre.
    const c0 = centres[0]!; const top0 = toWorld(plane, c0.x, c0.y); const probeLen = Math.max(0.01, Math.min(f.end === "throughAll" ? 1 : f.depth, 1));
    const solidOn = (dir: Vec3) => bodies.some((b) => { try { const probe = R.makeCylinder(f.diameter / 2, probeLen, top0, dir); return bboxOverlap(b.shape, probe) && R.measureVolume(b.shape.intersect(probe) as Shape3D) > 1e-9; } catch { return false; } });
    if (!solidOn(down) && solidOn(plane.normal)) down = plane.normal;
  }
  const depth = f.end === "throughAll" ? THROUGH : f.depth;
  let out: Shape3D | null = null;
  for (const c of centres) {
    const top = toWorld(plane, c.x, c.y);
    let t: Shape3D = R.makeCylinder(f.diameter / 2, depth, top, down);
    if (f.style === "counterbore") {
      if (!(f.cbDiameter && f.cbDiameter > f.diameter && f.cbDepth && f.cbDepth > 0)) throw new Error("Counterbore needs a diameter larger than the hole and a depth");
      t = t.fuse(R.makeCylinder(f.cbDiameter / 2, f.cbDepth, top, down));
    } else if (f.style === "countersink") {
      const csD = f.csDiameter ?? 0; const ang = (f.csAngle ?? 90) * Math.PI / 180;
      if (!(csD > f.diameter)) throw new Error("Countersink diameter must be larger than the hole");
      const h = (csD / 2) / Math.tan(ang / 2);
      // Right triangle in a plane containing the axis (local y = sketch normal), revolved into a cone pointing into the material.
      const up = mul(down, -1);
      const side: CadPlane = { origin: top, xDir: plane.xDir, normal: cross(plane.xDir, up) };
      const tri = R.draw([0, 0]).lineTo([csD / 2, 0]).lineTo([0, -h]).close();
      const cone = (tri.sketchOnPlane(rPlane(side)) as R.Sketch).revolve(up, { origin: top, angle: 360 });
      t = t.fuse(cone);
    }
    out = out ? out.fuse(t) : t;
  }
  return out!;
}

function edgeMatches(e: R.Edge, p: Vec3, tol: number): boolean {
  for (let i = 0; i <= 8; i++) {
    const q = e.pointAt(i / 8); const d = Math.hypot(q.x - p[0], q.y - p[1], q.z - p[2]);
    if (d < tol) return true;
  }
  // Closer test against a finer sampling for long curved edges.
  let best = Infinity;
  for (let i = 0; i <= 64; i++) { const q = e.pointAt(i / 64); best = Math.min(best, Math.hypot(q.x - p[0], q.y - p[1], q.z - p[2])); }
  return best < tol * 4;
}

export interface BuiltPart { bodies: Body[]; sketches: Record<string, CadSketchInfo>; errors: Record<string, string> }

export function buildPart(part: PartDoc): BuiltPart {
  if (!ready) throw new Error("CAD kernel isn't initialised");
  const upTo = part.rollback ?? part.features.length;
  let bodies: Body[] = [];
  const sketches: Record<string, CadSketchInfo> = {};
  const errors: Record<string, string> = {};
  const tools = new Map<string, Tool>();
  const sketchById = new Map<string, CadSketchFeature>();
  for (const f of part.features.slice(0, upTo)) {
    if (f.suppressed) continue;
    try {
      switch (f.type) {
        case "sketch": sketchById.set(f.id, f); sketches[f.id] = sketchInfo(f); break;
        case "extrude": case "revolve": case "hole": {
          const sk = sketchById.get(f.sketch); if (!sk) throw new Error("Its sketch is missing or comes later");
          const tool = f.type === "extrude" ? extrudeTool(sk, f) : f.type === "revolve" ? revolveTool(sk, f) : holeTool(sk, f, bodies);
          const op: CadOp = f.type === "hole" ? "remove" : f.op;
          tools.set(f.id, { shape: tool, op });
          bodies = applyOp(bodies, tool, op, f.id);
          break;
        }
        case "fillet": case "chamfer": {
          const size = f.type === "fillet" ? f.radius : f.distance;
          if (!(size > 0)) throw new Error(`${f.type === "fillet" ? "Radius" : "Distance"} must be greater than zero`);
          if (!f.edges.length) throw new Error("Select edges");
          let found = 0;
          bodies = bodies.map((b) => {
            const diag = Math.max(1, len(sub(b.shape.boundingBox.bounds[1] as Vec3, b.shape.boundingBox.bounds[0] as Vec3)));
            const tol = Math.max(1e-3, diag * 1e-4);
            const hit = (e: R.Edge) => f.edges.some((r) => edgeMatches(e, r.p, tol));
            const n = b.shape.edges.filter(hit).length; if (!n) return b; found += n;
            const pick = (e: R.Edge) => (hit(e) ? size : null);
            const s = f.type === "fillet" ? b.shape.fillet(pick as never) : b.shape.chamfer(pick as never);
            return { ...b, shape: s };
          });
          if (!found) throw new Error("Its edges no longer exist; edit it and pick them again");
          break;
        }
        case "shell": {
          if (!(f.thickness > 0)) throw new Error("Thickness must be greater than zero");
          if (!bodies.length) throw new Error("Nothing to shell yet");
          bodies = bodies.map((b) => {
            const faces = b.shape.faces.filter((fc) => f.faces.some((r) => {
              let n: R.Vector; try { n = fc.normalAt(r.p); } catch { try { n = fc.normalAt(); } catch { return false; } }
              const onIt = (() => { try { const d = R.measureDistanceBetween(fc, R.makeVertex(r.p)); return d < 1e-3; } catch { return false; } })();
              return onIt && n.x * r.n[0] + n.y * r.n[1] + n.z * r.n[2] > 0.99;
            }));
            if (!faces.length) return b;
            void 0;
            return { ...b, shape: b.shape.shell(f.thickness, (fd) => fd.inList(faces)) };
          });
          break;
        }
        case "pattern": {
          const n = Math.max(1, Math.round(f.count));
          if (n < 2) throw new Error("Count must be at least 2");
          for (const id of f.features) {
            const t = tools.get(id); if (!t) throw new Error("A patterned feature is missing, failed, or isn't an extrude, revolve or hole");
            for (let i = 1; i < n; i++) {
              let s = t.shape.clone();
              if (f.kind === "linear") {
                const d = norm(f.direction ?? [1, 0, 0]); if (!(f.spacing && f.spacing > 0)) throw new Error("Spacing must be greater than zero");
                s = s.translate(...mul(d, f.spacing * i));
              } else {
                const ax = f.axis ?? { origin: [0, 0, 0], dir: [0, 0, 1] }; const total = f.angle ?? 360;
                const step = Math.abs(total) >= 360 ? total / n : total / (n - 1);
                s = s.rotate(step * i, ax.origin, norm(ax.dir));
              }
              bodies = applyOp(bodies, s, t.op, `${f.id}:${i}`);
            }
          }
          break;
        }
      }
    } catch (err) {
      errors[f.id] = cleanError(err);
    }
  }
  return { bodies, sketches, errors };
}

function cleanError(err: unknown): string {
  let m = err instanceof Error ? err.message : typeof err === "number" ? `OpenCascade error ${err}` : String(err);
  if (typeof WebAssembly !== "undefined" && "Exception" in WebAssembly && err instanceof (WebAssembly as unknown as { Exception: new () => object }).Exception) {
    try {
      const [type, msg] = (R.getOC() as unknown as { getExceptionMessage(e: unknown): [string, string] }).getExceptionMessage(err);
      m = `Geometry kernel error (${type}${msg ? `: ${msg}` : ""}). Try different sizes or selections.`;
    } catch { m = "Geometry kernel error. Try different sizes or selections."; }
  }
  return m.length > 200 ? m.slice(0, 200) + "…" : m;
}

/* ---------------- output ---------------- */

export function meshPart(built: BuiltPart, opts?: { tolerance?: number; angularTolerance?: number }): CadMeshBody[] {
  const tol = opts?.tolerance ?? 0.02, ang = opts?.angularTolerance ?? 0.15;
  return built.bodies.map((b) => {
    const m = b.shape.mesh({ tolerance: tol, angularTolerance: ang });
    const em = b.shape.meshEdges({ tolerance: tol, angularTolerance: ang });
    const faceList = b.shape.faces; const edgeList = b.shape.edges;
    // The extractors tag groups with each sub-shape's hash code.
    const faceByHash = new Map(faceList.map((f, i) => [f.hashCode, { f, i }]));
    const edgeByHash = new Map(edgeList.map((e, i) => [e.hashCode, { e, i }]));
    const faces = m.faceGroups.map((g) => {
      const hit = faceByHash.get(g.faceId); const fc = hit?.f;
      // normalAt(point) projects onto the surface and fails when the point is on a cylinder's axis; use the UV middle.
      let c: R.Vector | null = null, n: R.Vector | null = null;
      try { c = fc ? fc.center : null; } catch { c = null; }
      try { n = fc ? fc.normalAt() : null; } catch { n = null; }
      const center: Vec3 = c ? [c.x, c.y, c.z] : [0, 0, 0]; const normal: Vec3 = n ? [n.x, n.y, n.z] : [0, 0, 1];
      let plane: CadPlane | undefined;
      if (fc && fc.geomType === "PLANE") {
        // x direction: the world axis least aligned with the normal, projected into the plane.
        const ref: Vec3 = Math.abs(normal[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
        const x = norm(cross(ref, normal)); plane = { origin: center, normal, xDir: Math.abs(normal[2]) > 0.9 ? [1, 0, 0] : x };
      }
      return { start: g.start, count: g.count, index: hit?.i ?? -1, plane, center, normal };
    });
    const edges = em.edgeGroups.map((g) => {
      const eh = edgeByHash.get(g.edgeId); const e = eh?.e; let p: R.Vector | null = null; try { p = e ? e.pointAt(0.5) : null; } catch { p = null; }
      return { start: g.start, count: g.count, index: eh?.i ?? -1, mid: (p ? [p.x, p.y, p.z] : [0, 0, 0]) as Vec3 };
    });
    const props = R.measureShapeVolumeProperties(b.shape);
    const bb = b.shape.boundingBox.bounds;
    const out: CadMeshBody = {
      id: b.id, feature: b.feature,
      positions: Float32Array.from(m.vertices), normals: Float32Array.from(m.normals), indices: Uint32Array.from(m.triangles),
      faces, edgeLines: Float32Array.from(em.lines), edges,
      volume: props.volume, area: R.measureArea(b.shape), bbox: { min: bb[0] as Vec3, max: bb[1] as Vec3 },
      centerOfMass: props.centerOfMass as Vec3,
    };
    props.delete?.();
    return out;
  });
}

export function rebuild(part: PartDoc): CadBuildResult {
  const t0 = performance.now();
  const built = buildPart(part);
  const bodies = meshPart(built);
  return { bodies, sketches: built.sketches, errors: built.errors, ms: performance.now() - t0 };
}

async function blobBytes(b: Blob): Promise<Uint8Array> { return new Uint8Array(await b.arrayBuffer()); }

export async function exportPart(part: PartDoc, format: "step" | "stl", opts: CadExportOptions = {}): Promise<Uint8Array> {
  try { return await exportPartInner(part, format, opts); } catch (err) { throw err instanceof Error ? err : new Error(cleanError(err)); }
}
async function exportPartInner(part: PartDoc, format: "step" | "stl", opts: CadExportOptions): Promise<Uint8Array> {
  const built = buildPart({ ...part, rollback: undefined });
  if (!built.bodies.length) throw new Error("The part has no solid to export");
  const failed = Object.keys(built.errors);
  if (failed.length) throw new Error(`Fix the failing features first (${failed.map((id) => part.features.find((f) => f.id === id)?.name ?? id).join(", ")})`);
  if (format === "step") {
    const unit = opts.unit === "in" ? "inch" : "mm";
    const shapes = built.bodies.map((b, i) => ({ shape: b.shape, name: built.bodies.length > 1 ? `${part.name} ${i + 1}` : part.name, color: part.color ?? "#9aa4ae" }));
    return blobBytes(R.exportSTEP(shapes, { unit, modelUnit: "mm" }));
  }
  let all = built.bodies[0]!.shape;
  for (const b of built.bodies.slice(1)) all = all.fuse(b.shape);
  return blobBytes(all.blobSTL({ tolerance: opts.tolerance ?? 0.01, angularTolerance: opts.angularTolerance ?? 0.1, binary: opts.binary ?? true }));
}

/**
 * Several placed parts in one file. Each distinct Part Studio is built once; every item gets a
 * placed copy. STEP: one named, coloured product per item (the names come back as the node names
 * when the file is imported). STL: everything fused into one mesh.
 */
export async function exportAssembly(items: CadAssemblyItem[], format: "step" | "stl", opts: CadExportOptions = {}): Promise<Uint8Array> {
  try { return await exportAssemblyInner(items, format, opts); } catch (err) { throw err instanceof Error ? err : new Error(cleanError(err)); }
}
async function exportAssemblyInner(items: CadAssemblyItem[], format: "step" | "stl", opts: CadExportOptions): Promise<Uint8Array> {
  if (!items.length) throw new Error("The assembly has no parts");
  const built = new Map<string, BuiltPart>();
  for (const it of items) {
    if (built.has(it.part.id)) continue;
    const b = buildPart({ ...it.part, rollback: undefined });
    const failed = Object.keys(b.errors);
    if (failed.length) throw new Error(`Fix the failing features in ${it.part.name} first (${failed.map((id) => it.part.features.find((f) => f.id === id)?.name ?? id).join(", ")})`);
    if (!b.bodies.length) throw new Error(`${it.part.name} has no solid`);
    built.set(it.part.id, b);
  }
  const placed = items.map((it) => {
    const bodies = built.get(it.part.id)!.bodies;
    let shape = bodies[0]!.shape.clone();
    for (const b of bodies.slice(1)) shape = shape.fuse(b.shape.clone());
    const { axis, deg } = quatToAxisAngle(it.pose.q);
    if (deg > 1e-12) shape = shape.rotate(deg, [0, 0, 0], axis);
    const [x, y, z] = it.pose.p;
    if (x || y || z) shape = shape.translate(x, y, z);
    return { shape, name: it.name, color: it.color ?? it.part.color ?? "#9aa4ae" };
  });
  if (format === "step") return blobBytes(R.exportSTEP(placed, { unit: opts.unit === "in" ? "inch" : "mm", modelUnit: "mm" }));
  let all = placed[0]!.shape;
  for (const p of placed.slice(1)) all = all.fuse(p.shape);
  return blobBytes(all.blobSTL({ tolerance: opts.tolerance ?? 0.01, angularTolerance: opts.angularTolerance ?? 0.1, binary: opts.binary ?? true }));
}

export async function measureStep(data: Uint8Array): Promise<{ volume: number; bbox: { min: Vec3; max: Vec3 }; solids: number }> {
  const shape = await R.importSTEP(new Blob([data as BlobPart]));
  const solids = solidsOf(shape as R.Shape3D);
  const bb = shape.boundingBox.bounds;
  return { volume: R.measureVolume(shape as R.Shape3D), bbox: { min: bb[0] as Vec3, max: bb[1] as Vec3 }, solids };
}
function solidsOf(s: R.Shape3D): number { return s.solids.length; }
