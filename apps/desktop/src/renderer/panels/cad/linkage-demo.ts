/**
 * Practice parts and "Show me" steps for the Academy's linkage lesson: a four-bar (base with a
 * post, crank 40, coupler 120, rocker 80 between hole centres) built with the same edits the
 * Assembly tools make.
 */
import { FLICKS_PER_SECOND, solveAssembly, type AssemblyDoc, type AssemblyMate, type CadFeature, type CadSketchFeature, type MateConnector, type PartDoc, type Vec3 } from "@apex/contract";
import { useEditor } from "../../state/store";
import { useCad } from "./cad-state";
import { uid } from "./cad-model";
import { activeAssembly, editAssembly, insertPart, newAssemblyDoc, useAsm } from "./AssemblyStudio";
import { newMate, setMateValue, settleLoops, toggleMateKey } from "./assembly-model";

const ed = () => useEditor.getState();

export const LINKAGE = { base: "Link base", crank: "Crank", coupler: "Coupler", rocker: "Rocker" } as const;
const LENGTHS = { base: 100, crank: 40, coupler: 120, rocker: 80 } as const;
const THICK = 4, POST = 12;

function sketch(offset: number, build: (p: (x: number, y: number) => string, add: (c: CadSketchFeature["curves"][number]) => void) => void): CadSketchFeature {
  const sk: CadSketchFeature = { id: uid("sk"), name: "Sketch", type: "sketch", plane: { kind: "std", name: "Top", ...(offset ? { offset } : {}) }, points: [], curves: [], constraints: [] };
  build((x, y) => { const id = uid("p"); sk.points.push({ id, x, y }); return id; }, (c) => sk.curves.push(c));
  return sk;
}
const rect = (x0: number, y0: number, x1: number, y1: number) => sketch(0, (p, add) => {
  const q = [p(x0, y0), p(x1, y0), p(x1, y1), p(x0, y1)];
  q.forEach((a, i) => add({ id: uid("l"), type: "line", a, b: q[(i + 1) % 4]! }));
});
const circles = (offset: number, cs: [number, number, number][]) => sketch(offset, (p, add) => { for (const [x, y, r] of cs) add({ id: uid("c"), type: "circle", c: p(x, y), r }); });

/** A flat bar with Ø4 holes `len` apart (the first at the origin). */
function bar(name: string, len: number, color: string, post = false): PartDoc {
  const outline = rect(-6, -6, len + 6, 6), holes = circles(THICK, [[0, 0, 2], ...(post ? [] : [[len, 0, 2] as [number, number, number]])]);
  const features: CadFeature[] = [
    outline, { id: uid("f"), name: "Extrude 1", type: "extrude", sketch: outline.id, depth: THICK, end: "blind", op: "new" },
    holes, { id: uid("f"), name: "Holes", type: "extrude", sketch: holes.id, depth: 0, end: "throughAll", op: "remove", flip: true },
  ];
  if (post) { const s = circles(THICK, [[len, 0, 3]]); features.push(s, { id: uid("f"), name: "Post", type: "extrude", sketch: s.id, depth: POST, end: "blind", op: "add" }); }
  return { id: uid("part"), name, units: "mm", color, features };
}

/** Add the four practice links as Part Studios (once). */
export function addLinkageParts() {
  const have = new Set((ed().project.parts ?? []).map((p) => p.name));
  const parts = [bar(LINKAGE.base, LENGTHS.base, "#6f7a86", true), bar(LINKAGE.crank, LENGTHS.crank, "#c9a25a"), bar(LINKAGE.coupler, LENGTHS.coupler, "#8a96a3"), bar(LINKAGE.rocker, LENGTHS.rocker, "#b0736a")].filter((p) => !have.has(p.name));
  if (parts.length) ed().apply("Add practice links", (d) => { (d.parts ??= []).push(...parts); });
  ed().set({ workspace: "cad" });
}

const partId = (name: string) => ed().project.parts?.find((p) => p.name === name)?.id;
const instOf = (asm: AssemblyDoc, name: string) => asm.instances.find((i) => i.partId === partId(name));

/** A new assembly with the base (fixed) and the three links inserted. */
export function demoInsertLinks() {
  addLinkageParts();
  const has = activeAssembly();
  if (!has || has.instances.length) newAssemblyDoc();
  for (const n of [LINKAGE.base, LINKAGE.crank, LINKAGE.coupler, LINKAGE.rocker]) { const id = partId(n); if (id) insertPart(id); }
}

const rim = (o: Vec3, z: 1 | -1): MateConnector => ({ origin: o, z: [0, 0, z], x: [1, 0, 0], label: "Round edge Ø4" });
function mate(asm: AssemblyDoc, name: string, a: string, ca: MateConnector, b: string, cb: MateConnector, flip: boolean): AssemblyMate | null {
  const ia = instOf(asm, a), ib = instOf(asm, b); if (!ia || !ib) return null;
  const m = newMate(asm, "revolute", { instance: ia.id, connector: ca }, { instance: ib.id, connector: cb });
  m.name = name; if (!flip) delete m.flip;
  return m;
}

/** Chain the links: base → crank → coupler → rocker, each sitting on the last. */
export function demoChain() {
  const asm = activeAssembly(); if (!asm) return;
  const ms = [
    mate(asm, "Crank pivot", LINKAGE.base, rim([0, 0, THICK], 1), LINKAGE.crank, rim([0, 0, 0], -1), true),
    mate(asm, "Crank pin", LINKAGE.crank, rim([LENGTHS.crank, 0, THICK], 1), LINKAGE.coupler, rim([0, 0, 0], -1), true),
    mate(asm, "Coupler pin", LINKAGE.coupler, rim([LENGTHS.coupler, 0, THICK], 1), LINKAGE.rocker, rim([0, 0, 0], -1), true),
  ].filter((m): m is AssemblyMate => !!m);
  editAssembly("Chain the links", (a) => { a.mates.push(...ms); });
}

/** Close the loop: the rocker's far hole over the top of the base's post. */
export function demoCloseLoop() {
  const asm = activeAssembly(); if (!asm) return;
  const m = mate(asm, "Rocker post", LINKAGE.rocker, rim([LENGTHS.rocker, 0, THICK], 1), LINKAGE.base, rim([LENGTHS.base, 0, THICK + POST], 1), false);
  if (m) editAssembly("Close the loop", (a) => { a.mates.push(m); settleLoops(a); });
}

/** Drive the first mate (the crank) at an angle. */
export function demoDrive(deg: number) {
  editAssembly("Drive the crank", (a) => { const m = a.mates[0]; if (!m) return; m.drive = true; setMateValue(m, deg, 0); settleLoops(a); });
}

/** Key the crank at 0 s and one and a quarter turns later at 2 s, then play. */
export function demoAnimate() {
  const S = FLICKS_PER_SECOND;
  editAssembly("Animate the crank", (a) => {
    const m = a.mates.find((x) => x.drive) ?? a.mates[0]; if (!m) return;
    const v0 = m.value?.value ?? 0;
    if (!m.value?.keyframes?.length) toggleMateKey(m, v0, 0);
    setMateValue(m, v0 + 360, 2 * S);
  });
  useAsm.getState().set({ time: 0, playing: true });
}

/** Lesson checks: the active assembly's solve. */
export function activeSolve() {
  const id = useCad.getState().activeAssemblyId;
  const asm = ed().project.assemblies?.find((a) => a.id === id);
  return asm ? { asm, sol: solveAssembly(asm) } : null;
}
