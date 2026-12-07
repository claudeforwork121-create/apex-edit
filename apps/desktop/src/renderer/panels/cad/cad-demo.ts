/** "Show me" helpers for the Academy's CAD lessons: the same edits the Part Studio tools make. */
import type { CadFeature, CadSketchFeature, Vec3 } from "@apex/contract";
import { useEditor } from "../../state/store";
import { useCad } from "./cad-state";
import { activePart, editPart, finishSketch, newPartStudio } from "./PartStudio";
import { addConstraint, defaultFeature, newSketch, resolve, uid, type SketchGeom } from "./cad-model";

const cad = () => useCad.getState();
const sketches = () => (activePart()?.features ?? []).filter((f): f is CadSketchFeature => f.type === "sketch");

function writeSketch(sk: CadSketchFeature, g: SketchGeom) {
  const { geom } = resolve(g);
  editPart("Sketch", (p) => { const f = p.features.find((x) => x.id === sk.id); if (f?.type === "sketch") { f.points = geom.points; f.curves = geom.curves; f.constraints = geom.constraints; } });
}

/** A rough rectangle on Top, squared up with horizontal/vertical constraints (no sizes yet). */
export function demoRectangle() {
  if (!activePart()) newPartStudio();
  const part = activePart()!; useEditor.getState().set({ workspace: "cad" });
  let sk = sketches().find((s) => s.curves.length === 0);
  if (!sk) { sk = newSketch(part, { kind: "std", name: "Top" }); const s0 = sk; editPart(`New ${s0.name}`, (p) => { p.features.push(s0); }); }
  const ids = ["a", "b", "c", "d"].map(() => uid("p")); const P: [number, number][] = [[-22, -13], [24, -13], [24, 16], [-22, 16]];
  const lines = ids.map(() => uid("l"));
  let g: SketchGeom = { points: ids.map((id, i) => ({ id, x: P[i]![0], y: P[i]![1] })), curves: lines.map((id, i) => ({ id, type: "line" as const, a: ids[i]!, b: ids[(i + 1) % 4]! })), constraints: [] };
  g = addConstraint(g, { type: "horizontal", line: lines[0]! }); g = addConstraint(g, { type: "horizontal", line: lines[2]! });
  g = addConstraint(g, { type: "vertical", line: lines[1]! }); g = addConstraint(g, { type: "vertical", line: lines[3]! });
  writeSketch(sk, g);
  cad().set({ sketchId: sk.id, tool: "select" });
}

/** Add a length dimension to the first horizontal (w) or vertical (h) line of the latest sketch. */
export function demoDimension(which: "h" | "v", value: number, finish = false) {
  const sk = sketches().find((s) => s.curves.filter((c) => c.type === "line").length >= 4); if (!sk) return;
  const kind = which === "h" ? "horizontal" : "vertical";
  const line = sk.curves.find((c) => sk.constraints.some((k) => k.type === kind && k.line === c.id));
  if (!line) return;
  const g = addConstraint({ points: sk.points, curves: sk.curves, constraints: sk.constraints.filter((k) => !(k.type === "distance" && k.a === line.id)) }, { type: "distance", a: line.id, value });
  writeSketch(sk, g);
  if (finish) finishSketch();
}

export function demoExtrude(depth = 10) {
  const part = activePart(); if (!part) return;
  const f = defaultFeature(part, "extrude"); if (f.type !== "extrude") return;
  f.depth = depth; f.op = "new";
  editPart(`Add ${f.name}`, (p) => { p.features.push(f); });
  cad().set({ draft: null, sketchId: null });
}

function topCentre(): { c: Vec3; min: Vec3; max: Vec3 } | null {
  const b = cad().build?.bodies[0]; if (!b) return null;
  return { c: [(b.bbox.min[0] + b.bbox.max[0]) / 2, (b.bbox.min[1] + b.bbox.max[1]) / 2, b.bbox.max[2]], min: b.bbox.min, max: b.bbox.max };
}

export function demoHoleSketch() {
  const part = activePart(); const t = topCentre(); if (!part || !t) return;
  const sk = newSketch(part, { kind: "frame", plane: { origin: t.c, normal: [0, 0, 1], xDir: [1, 0, 0] }, label: "Face" });
  sk.points = [{ id: uid("p"), x: 0, y: 0 }];
  editPart(`New ${sk.name}`, (p) => { p.features.push(sk); });
  cad().set({ sketchId: null });
}

export function demoHole(diameter = 6) {
  const part = activePart(); if (!part) return;
  const f = defaultFeature(part, "hole") as Extract<CadFeature, { type: "hole" }>; f.diameter = diameter; f.end = "throughAll";
  editPart(`Add ${f.name}`, (p) => { p.features.push(f); });
}

export function demoFillet(radius = 2) {
  const part = activePart(); const t = topCentre(); if (!part || !t) return;
  const f = defaultFeature(part, "fillet") as Extract<CadFeature, { type: "fillet" }>; f.radius = radius;
  const z = (t.min[2] + t.max[2]) / 2;
  f.edges = [[t.min[0], t.min[1]], [t.max[0], t.min[1]], [t.max[0], t.max[1]], [t.min[0], t.max[1]]].map(([x, y]) => ({ p: [x!, y!, z] as Vec3 }));
  editPart(`Add ${f.name}`, (p) => { p.features.push(f); });
}
