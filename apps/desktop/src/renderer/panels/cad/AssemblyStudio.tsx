/**
 * CAD Assembly (Onshape-style): instances of Part Studios on the left with their mates, the
 * assembly in the middle, a mate dialog on the right and an animation strip along the bottom.
 * Mates are fastened, revolute, slider, cylindrical, planar or ball; every motion can be
 * keyframed, closed loops (linkages) solve live, and the assembly can be sent to a 3D scene where
 * the same mates animate on the timeline.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import {
  assemblyDof, dragAssembly, evaluate, FLICKS_PER_SECOND, flicksToSeconds, isAngleDof, MATE_DOFS, secondsToFlicks, solveAssembly,
  RELATION_KINDS, relationDof,
  type AssemblyDoc, type AssemblyMate, type CadAssemblyItem, type CadBuildResult, type Flicks, type Id, type MateDof, type MateRelation, type MateSide, type MateType, type PartDoc, type RelationType, type Vec3,
} from "@apex/contract";
import { useEditor } from "../../state/store";
import { engine } from "../../engine";
import { addModelToScene, importPaths } from "../../commands";
import { pushKeyHandler } from "../../shortcuts";
import { showContextMenu } from "../../ui/common";
import { useCad } from "./cad-state";
import { fmtAngle, fmtLen } from "./cad-model";
import { AsmView, type AsmPick } from "./asm-view";
import { COLORS } from "./cad-view";
import {
  clearMateKeys, connectorFromEdge, connectorFromFace, defaultLimits, dofLabel, dofLimit, dofTrack, ensureDofs, makeInstance, MATE_NAMES, MATE_TYPES, mateKeyed, mateKeyTimes,
  newAssembly, newMate, newRelation, pruneRelations, RELATION_NAMES, RELATION_TYPES, relationMates, setDofLimit, setMateDof, settleLoops, suggestRelation, toggleMateKey, uniqueName,
} from "./assembly-model";
import { AngleField, LenField, PartTabs } from "./PartStudio";

const ed = () => useEditor.getState();
const cad = () => useCad.getState();

/* ---------------- UI state ---------------- */

interface MateDraft { mate: Omit<AssemblyMate, "a" | "b"> & { a?: MateSide; b?: MateSide }; index: number; isNew: boolean }
interface RelDraft { rel: MateRelation; index: number; isNew: boolean; /** The ratio was typed, so picking mates doesn't replace it. */ touched?: boolean }
interface AsmUi {
  selected: Id[];
  mateSel: Id | null;
  relSel: Id | null;
  draft: MateDraft | null;
  relDraft: RelDraft | null;
  /** Which side of the draft mate the next click fills. */
  picking: "a" | "b" | null;
  time: Flicks;
  playing: boolean;
  fitNonce: number;
  view: { nonce: number; dir: "top" | "front" | "right" | "iso" } | null;
  /** Bumped when a part build lands. */
  builds: number;
  lastExport?: { format: "step" | "stl"; at: number };
  lastSend?: number;
  set: (p: Partial<AsmUi>) => void;
}
export const useAsm = create<AsmUi>()((set) => ({
  selected: [], mateSel: null, relSel: null, draft: null, relDraft: null, picking: null, time: 0, playing: false, fitNonce: 0, view: null, builds: 0,
  set: (p) => set(p),
}));
const asmUi = () => useAsm.getState();

/* ---------------- part builds (shared, keyed by the immutable part object) ---------------- */

const builds = new WeakMap<PartDoc, CadBuildResult>();
const building = new WeakSet<PartDoc>();
export function buildOf(part: PartDoc | undefined): CadBuildResult | null {
  if (!part) return null;
  const b = builds.get(part); if (b) return b;
  if (!building.has(part) && engine.cad) {
    building.add(part);
    engine.cad.rebuild(part).then((r) => { builds.set(part, r); asmUi().set({ builds: asmUi().builds + 1 }); })
      .catch((e: Error) => { building.delete(part); if (e.message !== "superseded") ed().toast("error", `CAD: ${e.message}`); else setTimeout(() => { asmUi().set({ builds: asmUi().builds + 1 }); }, 50); });
  }
  return null;
}
const partOf = (id: Id) => ed().project.parts?.find((p) => p.id === id);

/* ---------------- document access ---------------- */

export function activeAssembly(): AssemblyDoc | null {
  const id = cad().activeAssemblyId; return ed().project.assemblies?.find((a) => a.id === id) ?? null;
}
export function editAssembly(label: string, recipe: (a: AssemblyDoc) => void, mergeKey?: string) {
  const id = activeAssembly()?.id; if (!id) return;
  ed().apply(label, (d) => { const a = d.assemblies?.find((x) => x.id === id); if (a) recipe(a); }, mergeKey);
}
export function newAssemblyDoc() {
  const n = (ed().project.assemblies?.length ?? 0) + 1;
  const a = newAssembly(`Assembly ${n}`);
  ed().apply("New Assembly", (d) => { (d.assemblies ??= []).push(a); });
  cad().set({ activeAssemblyId: a.id, sketchId: null, draft: null, modelSel: [] });
  asmUi().set({ selected: [], mateSel: null, relSel: null, draft: null, relDraft: null, picking: null, time: 0, playing: false });
  return a;
}
export function insertPart(partId: Id) {
  const asm = activeAssembly(); const part = partOf(partId); if (!asm || !part) return;
  const inst = makeInstance(asm, part, (pid) => buildOf(partOf(pid))?.bodies ?? null);
  editAssembly(`Insert ${part.name}`, (a) => { a.instances.push(inst); });
  asmUi().set({ selected: [inst.id], fitNonce: Date.now() });
  return inst;
}

export function openMate(type: MateType, edit?: Id) {
  const asm = activeAssembly(); if (!asm) return;
  if (edit) {
    const i = asm.mates.findIndex((m) => m.id === edit); if (i < 0) return;
    asmUi().set({ draft: { mate: structuredClone(asm.mates[i]!), index: i, isNew: false }, picking: null, mateSel: edit, relDraft: null });
    return;
  }
  const m = newMate(asm, type, undefined as never, undefined as never);
  delete (m as Partial<AssemblyMate>).a; delete (m as Partial<AssemblyMate>).b;
  asmUi().set({ draft: { mate: m, index: asm.mates.length, isNew: true }, picking: "a", mateSel: null, selected: [], relDraft: null });
}
function draftComplete(d: MateDraft | null): d is MateDraft & { mate: AssemblyMate } { return !!d?.mate.a && !!d.mate.b; }
export function commitMate(): boolean {
  const d = asmUi().draft; if (!draftComplete(d)) return false;
  const m = d.mate;
  editAssembly(d.isNew ? `Add ${m.name}` : `Edit ${m.name}`, (a) => { if (d.isNew) a.mates.push(m); else a.mates[d.index] = m; settleLoops(a); });
  asmUi().set({ draft: null, picking: null, mateSel: m.id });
  return true;
}
/** Fill the next empty side of the mate dialog from a pick. */
export function pickSide(p: AsmPick): string | null {
  const s = asmUi(); const d = s.draft; if (!d) return null;
  const side = s.picking ?? (!d.mate.a ? "a" : !d.mate.b ? "b" : null); if (!side) return null;
  const other = side === "a" ? d.mate.b : d.mate.a;
  if (other && other.instance === p.instance) return "Pick a face or edge on a different part";
  const c = p.kind === "edge" ? connectorFromEdge(p.body, p.index) : connectorFromFace(p.body, p.index, p.local);
  if (!c) return "Pick a flat face, a cylinder, a sphere, or a round edge";
  const mate = { ...d.mate, [side]: { instance: p.instance, connector: c } };
  const next = side === "a" && !mate.b ? "b" : null;
  s.set({ draft: { ...d, mate }, picking: next });
  return null;
}

/* ---------------- relations ---------------- */

const bodiesOfInstance = (asm: AssemblyDoc) => (id: Id) => { const i = asm.instances.find((x) => x.id === id); return i ? buildOf(partOf(i.partId))?.bodies ?? null : null; };

/** Open the relation dialog: a new relation (starting from the selected mate when it fits) or an existing one. */
export function openRelation(type: RelationType, edit?: Id) {
  const asm = activeAssembly(); if (!asm) return;
  if (edit) {
    const i = (asm.relations ?? []).findIndex((r) => r.id === edit); if (i < 0) return;
    asmUi().set({ relDraft: { rel: structuredClone(asm.relations![i]!), index: i, isNew: false, touched: true }, relSel: edit, draft: null, picking: null });
    return;
  }
  const as = relationMates(asm, type, "a"), bs = relationMates(asm, type, "b");
  const sel = asmUi().mateSel;
  const a = as.find((m) => m.id === sel) ?? as[0]; const b = type === "screw" ? a : bs.find((m) => m.id !== a?.id) ?? bs[0];
  const rel = newRelation(asm, type, a?.id ?? "", b?.id ?? "");
  if (a && b) Object.assign(rel, suggestRelation(asm, type, a.id, b.id, bodiesOfInstance(asm), asmUi().time));
  if (!rel.reverse) delete rel.reverse;
  asmUi().set({ relDraft: { rel, index: asm.relations?.length ?? 0, isNew: true }, relSel: null, draft: null, picking: null });
}
function relationComplete(r: MateRelation, asm: AssemblyDoc): boolean {
  const a = asm.mates.find((m) => m.id === r.a.mate), b = asm.mates.find((m) => m.id === r.b.mate);
  return !!a && !!b && (a !== b || r.type === "screw") && Number.isFinite(r.ratio) && r.ratio !== 0;
}
export function commitRelation(): boolean {
  const d = asmUi().relDraft; const asm = activeAssembly(); if (!d || !asm || !relationComplete(d.rel, asm)) return false;
  const r = d.rel;
  editAssembly(d.isNew ? `Add ${r.name}` : `Edit ${r.name}`, (a) => { const list = (a.relations ??= []); if (d.isNew) list.push(r); else list[d.index] = r; settleLoops(a); });
  asmUi().set({ relDraft: null, relSel: r.id });
  return true;
}
function editRelation(id: Id, label: string, recipe: (r: MateRelation) => void) {
  editAssembly(label, (a) => { const r = a.relations?.find((x) => x.id === id); if (r) { recipe(r); settleLoops(a); } });
}

function deleteSelection() {
  const s = asmUi(); const asm = activeAssembly(); if (!asm) return;
  if (s.relSel) { const r = asm.relations?.find((x) => x.id === s.relSel); editAssembly(`Delete ${r?.name ?? "relation"}`, (a) => { a.relations = a.relations?.filter((x) => x.id !== s.relSel); if (!a.relations?.length) delete a.relations; }); s.set({ relSel: null }); return; }
  if (s.mateSel) { const m = asm.mates.find((x) => x.id === s.mateSel); editAssembly(`Delete ${m?.name ?? "mate"}`, (a) => { a.mates = a.mates.filter((x) => x.id !== s.mateSel); pruneRelations(a); }); s.set({ mateSel: null }); return; }
  if (!s.selected.length) return;
  const ids = new Set(s.selected);
  editAssembly(ids.size > 1 ? "Delete instances" : `Delete ${asm.instances.find((i) => ids.has(i.id))?.name}`, (a) => {
    a.instances = a.instances.filter((i) => !ids.has(i.id));
    a.mates = a.mates.filter((m) => !ids.has(m.a.instance) && !ids.has(m.b.instance));
    pruneRelations(a);
  });
  s.set({ selected: [] });
}

/* ---------------- export / send ---------------- */

/** Items for the kernel at the assembly's solved placement (unique names, hidden parts left out of files only when asked). */
export function assemblyItems(asm: AssemblyDoc, t: Flicks = 0, includeHidden = true): CadAssemblyItem[] {
  const sol = solveAssembly(asm, t); const used = new Set<string>();
  const items: CadAssemblyItem[] = [];
  for (const i of asm.instances) {
    if (i.hidden && !includeHidden) continue;
    const part = partOf(i.partId); if (!part) continue;
    let name = i.name.trim() || part.name; for (let n = 2; used.has(name); n++) name = `${i.name} (${n})`; used.add(name);
    items.push({ part, name, pose: sol.poses[i.id]!, ...(i.color ? { color: i.color } : {}) });
  }
  return items;
}

export async function exportAssemblyFile(format: "step" | "stl") {
  const asm = activeAssembly(); if (!asm || !engine.cad?.exportAssembly) return;
  const base = ed().projectPath?.replace(/[\\/][^\\/]*$/, "") ?? await window.apex.getDefaultExportDir();
  const def = await window.apex.pathResolve(base, `${asm.name}.${format}`);
  const path = await window.apex.saveFileDialog({ title: `Export ${format.toUpperCase()}`, defaultPath: def, filters: [{ name: format.toUpperCase(), extensions: format === "step" ? ["step", "stp"] : ["stl"] }] });
  if (!path) return;
  try {
    const items = assemblyItems(asm, asmUi().time, false);
    const bytes = await engine.cad.exportAssembly(items, format, { unit: asm.units, tolerance: 0.01 });
    await window.apex.writeBinaryFile(path, bytes);
    asmUi().set({ lastExport: { format, at: Date.now() } });
    if (format === "step") {
      const m = await engine.cad.measureStep(bytes);
      const want = items.reduce((s, it) => s + (buildOf(it.part)?.bodies.reduce((v, b) => v + b.volume, 0) ?? 0), 0);
      const ok = m.solids >= items.length && want > 0 && Math.abs(m.volume - want) / want < 1e-6;
      ed().toast(ok ? "success" : "warning", ok ? `Exported and verified: ${asm.name}.step (${items.length} parts)` : `Exported ${asm.name}.step, but it doesn't match the model`, path);
    } else ed().toast("success", `Exported ${asm.name}.stl`, path);
  } catch (err) { ed().toast("error", `Export failed: ${(err as Error).message}`); }
}

/**
 * Write the assembly to the project's Parts folder, import it, and link it: 3D objects made from
 * it carry the mates, so revolute and slider values animate on the scene timeline.
 */
export async function sendAssemblyTo3D(): Promise<boolean> {
  const asm = activeAssembly(); if (!asm || !engine.cad?.exportAssembly) return false;
  try {
    const items = assemblyItems(asm, 0, true);
    if (!items.length) { ed().toast("warning", "Insert some parts first"); return false; }
    const base = ed().projectPath?.replace(/[\\/][^\\/]*$/, "") ?? await window.apex.getDefaultExportDir();
    const path = await window.apex.pathResolve(base, "Parts", `${asm.name}.step`);
    const bytes = await engine.cad.exportAssembly(items, "step", { unit: "mm" });
    await window.apex.writeBinaryFile(path, bytes);
    await importPaths([path]);
    const asset = [...ed().project.media].reverse().find((m) => m.path === path);
    if (!asset) return false;
    const sol = solveAssembly(asm, 0);
    const nodes: Record<Id, string> = {}; const rest: Record<Id, (typeof sol.poses)[string]> = {};
    // Names in the file follow assemblyItems' order (one per instance with a part).
    let k = 0;
    for (const i of asm.instances) { if (!partOf(i.partId)) continue; nodes[i.id] = items[k++]!.name; rest[i.id] = sol.poses[i.id]!; }
    // Every motion gets a value so it can be keyed in the 3D inspector.
    const mates = asm.mates.map((m) => ensureDofs(structuredClone(m)));
    const relations = asm.relations?.length ? structuredClone(asm.relations) : undefined;
    const sent = { path, at: new Date().toISOString(), instances: asm.instances, mates, ...(relations ? { relations } : {}), nodes, rest };
    ed().apply(`Send ${asm.name} to 3D`, (d) => {
      const a = d.assemblies?.find((x) => x.id === asm.id); if (a) a.sent = structuredClone(sent);
      // Objects made from an earlier send follow the new file; their own mate keys are kept.
      for (const sc of d.scenes) for (const o of sc.objects) {
        if (o.kind !== "model" || o.assembly?.sourceId !== asm.id) continue;
        const own = new Map(o.assembly.mates.map((m) => [m.id, m]));
        o.mediaId = asset.id;
        // Keep the object's own values for mates whose type didn't change.
        const keep = (m: AssemblyMate): AssemblyMate => {
          const x = own.get(m.id); if (!x || x.type !== m.type) return m;
          return { ...m, ...(x.value ? { value: x.value } : {}), ...(x.dofs ? { dofs: { ...m.dofs, ...x.dofs } } : {}) };
        };
        o.assembly = { sourceId: asm.id, instances: structuredClone(sent.instances), mates: structuredClone(sent.mates).map(keep), ...(relations ? { relations: structuredClone(relations) } : {}), nodes: { ...nodes }, rest: structuredClone(rest) };
      }
    });
    asmUi().set({ lastSend: Date.now() });
    if (ed().editingSceneId) { addModelToScene(asset); ed().toast("success", `${asm.name} added to the scene`, "Key its mates in the Inspector to animate them."); }
    else ed().toast("success", `${asm.name} added to Media`, "Drag it into a 3D scene; its mates animate there. Re-send after changes to update it.");
    return true;
  } catch (err) { ed().toast("error", `Couldn't send the assembly: ${(err as Error).message}`); return false; }
}

/* ---------------- component ---------------- */

export function AssemblyStudio({ asm }: { asm: AssemblyDoc }) {
  const parts = useEditor((s) => s.project.parts) ?? [];
  const draft = useAsm((s) => s.draft);
  const relDraft = useAsm((s) => s.relDraft);
  const time = useAsm((s) => s.time);
  useAsm((s) => s.builds);
  // Solve with the open mate or relation dialog as a live preview.
  const preview = useMemo<AssemblyDoc>(() => {
    let out = asm;
    if (draftComplete(draft)) { const mates = [...asm.mates]; if (draft.isNew) mates.push(draft.mate); else mates[draft.index] = draft.mate; out = { ...out, mates }; }
    if (relDraft && relationComplete(relDraft.rel, asm)) { const relations = [...(asm.relations ?? [])]; if (relDraft.isNew) relations.push(relDraft.rel); else relations[relDraft.index] = relDraft.rel; out = { ...out, relations }; }
    return out;
  }, [asm, draft, relDraft]);
  const sol = useMemo(() => solveAssembly(preview, time), [preview, time]);
  useEffect(() => { (window as unknown as { __asmSolve?: () => typeof sol }).__asmSolve = () => sol; }, [sol]);
  useAsmKeys();
  usePlayback(asm);
  return (
    <div className="cad" data-testid="asm">
      <AsmToolbar asm={asm} parts={parts} />
      <div className="cad-body">
        <div className="cad-left">
          <PartTabs parts={parts} active={asm.id} />
          <InstanceList asm={asm} sol={sol} />
          <MateList asm={asm} sol={sol} />
          <RelationList asm={asm} sol={sol} />
          <AsmStatus asm={preview} sol={sol} />
        </div>
        <div className="cad-center asm-center">
          <AsmViewport asm={preview} sol={sol} />
          <AnimStrip asm={asm} />
        </div>
        {draft && <MateDialog asm={asm} sol={sol} />}
        {relDraft && !draft && <RelationDialog asm={asm} sol={sol} />}
      </div>
    </div>
  );
}

function AsmToolbar({ asm, parts }: { asm: AssemblyDoc; parts: PartDoc[] }) {
  const v = (dir: "top" | "front" | "right" | "iso") => asmUi().set({ view: { nonce: Date.now(), dir } });
  return (
    <div className="cad-toolbar">
      <span className="cad-mode">Assembly</span>
      <button className="cad-tool" data-testid="asm-insert" title="Insert an instance of a Part Studio (I)" onClick={(e) => showContextMenu(e,
        parts.length ? parts.map((p) => ({ label: p.name, onClick: () => insertPart(p.id) })) : [{ label: "Make a Part Studio first", disabled: true, onClick: () => undefined }])}>Insert ▾</button>
      <span className="cad-sep" />
      {MATE_TYPES.map((t) => (
        <button key={t} className="cad-tool" data-testid={`asm-mate-${t}`} title={`${MATE_NAMES[t]} mate (${MATE_KEYS[t]})`} onClick={() => openMate(t)}>{MATE_NAMES[t]}</button>
      ))}
      <span className="cad-sep" />
      {RELATION_TYPES.map((t) => (
        <button key={t} className="cad-tool" data-testid={`asm-rel-${t}`} title={`${RELATION_NAMES[t]} relation${t === "gear" ? " (Shift+G)" : ""}: ${RELATION_HINTS[t]}`} onClick={() => openRelation(t)}>{RELATION_SHORT[t]}</button>
      ))}
      <span className="cad-sep" />
      <button className="cad-tool small" onClick={() => v("top")}>Top</button>
      <button className="cad-tool small" onClick={() => v("front")}>Front</button>
      <button className="cad-tool small" onClick={() => v("right")}>Right</button>
      <button className="cad-tool small" onClick={() => v("iso")}>Iso</button>
      <button className="cad-tool small" title="Fit (F)" onClick={() => asmUi().set({ fitNonce: Date.now() })}>Fit</button>
      <span className="spacer" />
      <select className="cad-units" value={asm.units} title="Display units" onChange={(e) => editAssembly("Change units", (a) => { a.units = e.target.value as AssemblyDoc["units"]; })}>
        <option value="mm">mm</option><option value="in">inch</option>
      </select>
      <button className="btn" data-testid="asm-export-step" onClick={() => void exportAssemblyFile("step")}>Export STEP</button>
      <button className="btn" onClick={() => void exportAssemblyFile("stl")}>Export STL</button>
      <button className="btn" data-testid="asm-send" title="Add to Media (and the open 3D scene); mates animate on the timeline" onClick={() => void sendAssemblyTo3D()}>Send to 3D</button>
    </div>
  );
}
const MATE_KEYS: Record<MateType, string> = { fastened: "Shift+F", revolute: "Shift+R", slider: "Shift+D", cylindrical: "Shift+C", planar: "Shift+P", ball: "Shift+B" };
const MATE_ICONS: Record<MateType, string> = { fastened: "⊞", revolute: "↻", slider: "⇕", cylindrical: "◎", planar: "▭", ball: "◉" };
const MATE_HINTS: Record<MateType, string> = {
  fastened: "Locks the second part to the first.",
  revolute: "Turns about the shared axis (blue).",
  slider: "Slides along the shared axis (blue).",
  cylindrical: "Turns about and slides along the shared axis (blue), like a pin in a hole.",
  planar: "Slides across the shared plane and turns in it, like a part resting on a table.",
  ball: "Turns any way about the shared point. Pick a sphere or a round edge.",
};
const RELATION_SHORT: Record<RelationType, string> = { gear: "Gear", rack: "Rack", screw: "Screw", linear: "Linear" };
const RELATION_ICONS: Record<RelationType, string> = { gear: "⚙", rack: "▤", screw: "◍", linear: "⇉" };
const RELATION_HINTS: Record<RelationType, string> = {
  gear: "one revolute turns another at a ratio (20 teeth driving 40 = 0.5).",
  rack: "a revolute turns, a slider moves: travel per turn is π × the pinion's pitch diameter.",
  screw: "a cylindrical mate slides by the lead for every turn (a nut on a bolt, a lead screw).",
  linear: "one slider moves another at a ratio.",
};
/** A mate's motion values for display, e.g. "30° · 12 mm". */
function fmtMate(m: AssemblyMate, v: Partial<Record<MateDof, number>> | undefined, units: AssemblyDoc["units"]): string {
  return MATE_DOFS[m.type].map((d) => (isAngleDof(d) ? fmtAngle(v?.[d] ?? 0) : fmtLen(v?.[d] ?? 0, units))).join(" · ");
}

/* ---------------- lists ---------------- */

type Sol = ReturnType<typeof solveAssembly>;

function InstanceList({ asm, sol }: { asm: AssemblyDoc; sol: Sol }) {
  const selected = useAsm((s) => s.selected);
  const rename = (id: Id, name: string) => { const n = window.prompt("Instance name", name); if (n?.trim()) editAssembly("Rename instance", (a) => { const i = a.instances.find((x) => x.id === id); if (i) i.name = uniqueName(a, n.trim(), id); }); };
  return (
    <div className="cad-features asm-list" data-testid="asm-instances">
      <div className="asm-head">Instances</div>
      {!asm.instances.length && <div className="cad-hint asm-empty">Insert a Part Studio to start.</div>}
      {asm.instances.map((i) => {
        const part = partOf(i.partId);
        const floating = sol.floating.includes(i.id);
        return (
          <div key={i.id} className={`cad-feat asm-row ${selected.includes(i.id) ? "editing" : ""} ${i.hidden ? "suppressed" : ""}`} data-testid="asm-instance"
            title={part ? `${part.name}${floating ? " · free: drag it in the view" : ""}` : "Its Part Studio was deleted"}
            onClick={(e) => { const s = asmUi(); asmUi().set({ mateSel: null, selected: e.shiftKey || e.ctrlKey || e.metaKey ? (s.selected.includes(i.id) ? s.selected.filter((x) => x !== i.id) : [...s.selected, i.id]) : [i.id] }); }}
            onDoubleClick={() => rename(i.id, i.name)}
            onContextMenu={(e) => showContextMenu(e, [
              { label: "Rename…", onClick: () => rename(i.id, i.name) },
              { label: i.fixed ? "Unfix" : "Fix", onClick: () => editAssembly(i.fixed ? "Unfix" : "Fix", (a) => { const x = a.instances.find((q) => q.id === i.id); if (x) { if (!i.fixed) x.pose = sol.poses[i.id]!; x.fixed = !i.fixed || undefined; } }) },
              { label: i.hidden ? "Show" : "Hide", onClick: () => editAssembly(i.hidden ? "Show" : "Hide", (a) => { const x = a.instances.find((q) => q.id === i.id); if (x) x.hidden = !i.hidden || undefined; }) },
              { label: "Insert another", onClick: () => insertPart(i.partId) },
              { label: "Open Part Studio", disabled: !part, onClick: () => cad().set({ activeAssemblyId: null, activePartId: i.partId }) },
              { separator: true },
              { label: "Delete", onClick: () => { asmUi().set({ selected: [i.id], mateSel: null }); deleteSelection(); } },
            ])}>
            <span className="cad-feat-ico">{i.fixed ? "⚓" : "▣"}</span>{i.name}
            {!part && <span className="cad-feat-err">!</span>}
            {floating && <span className="asm-tag">free</span>}
            <span className="spacer" />
            <button className="asm-mini" title={i.hidden ? "Show" : "Hide"} onClick={(e) => { e.stopPropagation(); editAssembly(i.hidden ? "Show" : "Hide", (a) => { const x = a.instances.find((q) => q.id === i.id); if (x) x.hidden = !i.hidden || undefined; }); }}>{i.hidden ? "◌" : "●"}</button>
          </div>
        );
      })}
    </div>
  );
}

function MateList({ asm, sol }: { asm: AssemblyDoc; sol: Sol }) {
  const mateSel = useAsm((s) => s.mateSel);
  const time = useAsm((s) => s.time);
  const name = (id: Id) => asm.instances.find((i) => i.id === id)?.name ?? "?";
  return (
    <div className="cad-features asm-list" data-testid="asm-mates">
      <div className="asm-head">Mates</div>
      {!asm.mates.length && <div className="cad-hint asm-empty">Join two parts with a mate: Fastened, Revolute, Slider, Cylindrical, Planar or Ball.</div>}
      {asm.mates.map((m) => {
        const st = sol.status[m.id];
        const keyed = mateKeyed(m);
        const onKey = keyed && mateKeyTimes(m).some((k) => Math.abs(k - time) < FLICKS_PER_SECOND / 1000);
        const drives = m.drive || keyed;
        return (
          <div key={m.id} className={`cad-feat asm-row ${mateSel === m.id ? "editing" : ""} ${m.suppressed ? "suppressed" : ""} ${st === "conflict" || st === "invalid" ? "error" : ""}`} data-testid="asm-mate-row"
            title={st === "conflict" ? "Can't be satisfied together with the other mates" : st === "redundant" ? "Already held by the other mates" : `${name(m.a.instance)} ↔ ${name(m.b.instance)}${drives && m.type !== "fastened" ? " · drives" : ""}`}
            onClick={() => asmUi().set({ mateSel: m.id, relSel: null, selected: [] })}
            onDoubleClick={() => openMate(m.type, m.id)}
            onContextMenu={(e) => showContextMenu(e, [
              { label: "Edit", onClick: () => openMate(m.type, m.id) },
              { label: "Rename…", onClick: () => { const n = window.prompt("Mate name", m.name); if (n?.trim()) editAssembly("Rename mate", (a) => { const x = a.mates.find((q) => q.id === m.id); if (x) x.name = n.trim(); }); } },
              { label: m.suppressed ? "Unsuppress" : "Suppress", onClick: () => editAssembly(m.suppressed ? "Unsuppress" : "Suppress", (a) => { const x = a.mates.find((q) => q.id === m.id); if (x) x.suppressed = !m.suppressed || undefined; }) },
              ...(m.type !== "fastened" ? [{ label: m.drive ? "Stop driving" : "Drive (keep this value in loops)", onClick: () => editAssembly(m.drive ? "Stop driving" : "Drive mate", (a) => { const x = a.mates.find((q) => q.id === m.id); if (x) { x.drive = !m.drive || undefined; settleLoops(a); } }) }] : []),
              ...(keyed ? [{ label: "Remove animation", onClick: () => editAssembly("Remove mate animation", (a) => { const x = a.mates.find((q) => q.id === m.id); if (x) { clearMateKeys(x, sol.dofValues?.[m.id] ?? {}); settleLoops(a); } }) }] : []),
              { separator: true },
              { label: "Delete", onClick: () => { asmUi().set({ mateSel: m.id, selected: [] }); deleteSelection(); } },
            ])}>
            <span className="cad-feat-ico">{MATE_ICONS[m.type]}</span>{m.name}
            {m.drive && m.type !== "fastened" && <span className="asm-tag" title="Keeps its value when it closes a loop with other mates">drive</span>}
            {followedBy(asm, sol, m.id) && <span className="asm-tag" data-testid="asm-follows" title={`Moved by ${followedBy(asm, sol, m.id)}`}>follows</span>}
            {(st === "conflict" || st === "invalid") && <span className="cad-feat-err">!</span>}
            <span className="spacer" />
            {m.type !== "fastened" && <>
              <span className="asm-val" data-testid="asm-mate-val">{fmtMate(m, sol.dofValues?.[m.id], asm.units)}</span>
              <button className={`asm-key ${keyed ? "keyed" : ""} ${onKey ? "on" : ""}`} data-testid="asm-mate-key" title={onKey ? "Remove the key here" : "Key this mate's values at the current time"}
                onClick={(e) => { e.stopPropagation(); editAssembly("Key mate", (a) => { const x = a.mates.find((q) => q.id === m.id); if (x) toggleMateKey(x, sol.dofValues?.[m.id] ?? {}, time); }); }}>◆</button>
            </>}
          </div>
        );
      })}
    </div>
  );
}

function AsmStatus({ asm, sol }: { asm: AssemblyDoc; sol: Sol }) {
  const conflicts = Object.values(sol.status).filter((s) => s === "conflict").length + Object.values(sol.relations ?? {}).filter((s) => s === "conflict" || s === "invalid").length;
  const dof = assemblyDof(asm, sol);
  return (
    <div className="cad-mass" data-testid="asm-status">
      <div><b>{asm.instances.length}</b> {asm.instances.length === 1 ? "instance" : "instances"} · <b>{asm.mates.length}</b> {asm.mates.length === 1 ? "mate" : "mates"}</div>
      <div className={conflicts ? "asm-bad" : ""}>{conflicts ? `${conflicts} conflicting mate${conflicts > 1 ? "s" : ""} or relation${conflicts > 1 ? "s" : ""}` : dof === 0 ? "Fully defined" : `${dof} degree${dof === 1 ? "" : "s"} of freedom`}</div>
    </div>
  );
}

/** Name of the relation that moves a mate, if one does. */
function followedBy(asm: AssemblyDoc, sol: Sol, mateId: Id): string | null {
  const f = sol.followed?.[mateId]; if (!f) return null;
  const names = Object.values(f).map((id) => asm.relations?.find((r) => r.id === id)?.name).filter(Boolean);
  return names.length ? names.join(", ") : null;
}
/** "1 : 0.5", "62.83 mm/turn", "1.25 mm lead". */
function fmtRelation(r: MateRelation, units: AssemblyDoc["units"]): string {
  const dir = r.reverse ? (r.type === "screw" ? " · left-hand" : " · reversed") : "";
  if (r.type === "gear" || r.type === "linear") return `1 : ${+r.ratio.toFixed(4)}${dir}`;
  return `${fmtLen(r.ratio, units)} ${r.type === "screw" ? "lead" : "/ turn"}${dir}`;
}

const REL_STATUS_TEXT: Partial<Record<string, string>> = {
  invalid: "Pick two mates with the right kind of motion",
  conflict: "Can't hold: both mates are keyed or driving, the motion already follows another relation, the relations go round in a circle, a limit stops it, or a mate in it closes a loop",
};

function RelationList({ asm, sol }: { asm: AssemblyDoc; sol: Sol }) {
  const relSel = useAsm((s) => s.relSel);
  const list = asm.relations ?? [];
  const mateName = (id: Id) => asm.mates.find((m) => m.id === id)?.name ?? "?";
  if (!list.length && !asm.mates.some((m) => m.type !== "fastened")) return null;
  return (
    <div className="cad-features asm-list" data-testid="asm-relations">
      <div className="asm-head">Relations</div>
      {!list.length && <div className="cad-hint asm-empty">Couple two mates: Gear, Rack, Screw or Linear.</div>}
      {list.map((r) => {
        const st = sol.relations?.[r.id];
        const bad = st === "conflict" || st === "invalid";
        return (
          <div key={r.id} className={`cad-feat asm-row ${relSel === r.id ? "editing" : ""} ${r.suppressed ? "suppressed" : ""} ${bad ? "error" : ""}`} data-testid="asm-rel-row"
            title={REL_STATUS_TEXT[st ?? ""] ?? (r.type === "screw" ? mateName(r.a.mate) : `${mateName(r.a.mate)} → ${mateName(r.b.mate)}`)}
            onClick={() => asmUi().set({ relSel: r.id, mateSel: null, selected: [] })}
            onDoubleClick={() => openRelation(r.type, r.id)}
            onContextMenu={(e) => showContextMenu(e, [
              { label: "Edit", onClick: () => openRelation(r.type, r.id) },
              { label: "Rename…", onClick: () => { const n = window.prompt("Relation name", r.name); if (n?.trim()) editRelation(r.id, "Rename relation", (x) => { x.name = n.trim(); }); } },
              { label: r.reverse ? "Turn the normal way" : "Reverse direction", onClick: () => editRelation(r.id, "Reverse relation", (x) => { x.reverse = !r.reverse || undefined; }) },
              { label: r.suppressed ? "Unsuppress" : "Suppress", onClick: () => editRelation(r.id, r.suppressed ? "Unsuppress" : "Suppress", (x) => { x.suppressed = !r.suppressed || undefined; }) },
              { separator: true },
              { label: "Delete", onClick: () => { asmUi().set({ relSel: r.id, mateSel: null, selected: [] }); deleteSelection(); } },
            ])}>
            <span className="cad-feat-ico">{RELATION_ICONS[r.type]}</span>{r.name}
            {bad && <span className="cad-feat-err">!</span>}
            <span className="spacer" />
            <span className="asm-val" data-testid="asm-rel-val">{fmtRelation(r, asm.units)}</span>
          </div>
        );
      })}
    </div>
  );
}

function RelationDialog({ asm, sol }: { asm: AssemblyDoc; sol: Sol }) {
  const d = useAsm((s) => s.relDraft)!;
  const time = useAsm((s) => s.time);
  const r = d.rel;
  const set = (patch: Partial<MateRelation>, touched = d.touched) => asmUi().set({ relDraft: { ...d, rel: { ...r, ...patch }, ...(touched ? { touched } : {}) } });
  const as = relationMates(asm, r.type, "a"), bs = relationMates(asm, r.type, "b");
  /** Picking mates (or a type) re-suggests the ratio and direction unless the ratio was typed. */
  const choose = (patch: Partial<MateRelation>) => {
    const next = { ...r, ...patch }; if (next.type === "screw") next.b = { mate: next.a.mate };
    if (!d.touched && next.a.mate && next.b.mate) Object.assign(next, suggestRelation(asm, next.type, next.a.mate, next.b.mate, bodiesOfInstance(asm), time));
    if (!next.reverse) delete next.reverse;
    asmUi().set({ relDraft: { ...d, rel: next } });
  };
  const kinds = RELATION_KINDS[r.type];
  const bMate = asm.mates.find((m) => m.id === r.b.mate);
  const bDof = bMate ? relationDof(r, "b", bMate.type) : undefined;
  const st = sol.relations?.[r.id];
  const ok = relationComplete(r, asm);
  const pick = (side: "a" | "b", label: string, list: AssemblyMate[]) => (
    <label className="cad-field">{label}
      <select data-testid={`asm-rel-${side}`} value={r[side].mate} onChange={(e) => choose({ [side]: { mate: e.target.value } })}>
        <option value="">Choose a mate…</option>
        {list.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
      </select>
    </label>
  );
  const ratioLabel = r.type === "gear" ? "Ratio (driven turns per turn)" : r.type === "linear" ? "Ratio (mm per mm)" : r.type === "rack" ? "Travel per turn" : "Lead (travel per turn)";
  return (
    <div className="cad-dialog" data-testid="asm-rel-dialog" onKeyDown={(e) => { if (e.key === "Enter" && (e.target as HTMLElement).tagName !== "SELECT") commitRelation(); }}>
      <div className="cad-dialog-head">
        <span className="cad-feat-ico">{RELATION_ICONS[r.type]}</span>
        <input className="cad-dialog-name" value={r.name} onChange={(e) => set({ name: e.target.value })} />
      </div>
      <div className="cad-seg asm-types">{RELATION_TYPES.map((t) => (
        <button key={t} className={r.type === t ? "active" : ""} data-testid={`asm-rel-type-${t}`} title={RELATION_HINTS[t]} onClick={() => {
          const keep = (side: "a" | "b") => { const m = asm.mates.find((x) => x.id === r[side].mate); return m && relationMates(asm, t, side).includes(m) ? m.id : (relationMates(asm, t, side)[0]?.id ?? ""); };
          choose({ type: t, a: { mate: keep("a") }, b: { mate: keep("b") } });
        }}>{RELATION_SHORT[t]}</button>
      ))}</div>
      {r.type === "screw" ? pick("a", "Cylindrical mate", as) : (<>
        {pick("a", kinds[0] === "angle" ? "Driving mate (turns)" : "Driving mate (slides)", as)}
        {pick("b", kinds[1] === "angle" ? "Driven mate (turns)" : "Driven mate (slides)", bs)}
      </>)}
      <p className="cad-hint">{RELATION_NAMES[r.type]}: {RELATION_HINTS[r.type]} Key either mate to animate it; the other follows.</p>
      {kinds[1] === "length" && kinds[0] === "angle"
        ? <LenField label={ratioLabel} mm={r.ratio} units={asm.units} testid="asm-rel-ratio" onChange={(v) => set({ ratio: v }, true)} />
        : <RatioField label={ratioLabel} value={r.ratio} onChange={(v) => set({ ratio: v }, true)} />}
      <label className="cad-check"><input type="checkbox" data-testid="asm-rel-reverse" checked={!!r.reverse} onChange={(e) => set({ reverse: e.target.checked || undefined })} />{r.type === "screw" ? "Left-hand thread" : "Reverse direction"}</label>
      {bDof && (isAngleDof(bDof)
        ? <AngleField label={r.type === "gear" ? "Phase (driven angle at 0)" : "Offset"} deg={r.offset ?? 0} testid="asm-rel-offset" onChange={(v) => set({ offset: v || undefined })} />
        : <LenField label="Offset (driven position at 0)" mm={r.offset ?? 0} units={asm.units} testid="asm-rel-offset" allowNegative onChange={(v) => set({ offset: v || undefined })} />)}
      {ok && (st === "conflict" || st === "invalid") && <p className="cad-hint asm-bad" data-testid="asm-rel-problem">{REL_STATUS_TEXT[st]}</p>}
      <div className="cad-dialog-foot">
        <button className="btn" onClick={() => asmUi().set({ relDraft: null })}>Cancel</button>
        <button className="btn primary" data-testid="asm-rel-ok" disabled={!ok} onClick={commitRelation}>{d.isNew ? "Add" : "Apply"} ✓</button>
      </div>
    </div>
  );
}

/** A plain ratio: accepts "0.5", "20/40" or "20:40" (teeth driving : teeth driven). */
function RatioField({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  const [text, setText] = useState(String(+value.toFixed(6))); const [bad, setBad] = useState(false);
  useEffect(() => { setText(String(+value.toFixed(6))); setBad(false); }, [value]);
  const commit = () => {
    const m = /^\s*([\d.]+)\s*[:/]\s*([\d.]+)\s*$/.exec(text); const v = m ? Number(m[1]) / Number(m[2]) : Number(text);
    if (!Number.isFinite(v) || v <= 0) { setBad(true); return; }
    setBad(false); if (Math.abs(v - value) > 1e-12) onChange(v);
  };
  return (
    <label className="cad-field">{label}
      <input className={bad ? "bad" : ""} data-testid="asm-rel-ratio" value={text} onChange={(e) => setText(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === "Enter") { e.stopPropagation(); commit(); } }} title="A number, or teeth as driving:driven (20:40)" />
    </label>
  );
}

/* ---------------- mate dialog ---------------- */

function MateDialog({ asm, sol }: { asm: AssemblyDoc; sol: Sol }) {
  const draft = useAsm((s) => s.draft)!;
  const picking = useAsm((s) => s.picking);
  const time = useAsm((s) => s.time);
  const m = draft.mate;
  const set = (patch: Partial<AssemblyMate>) => asmUi().set({ draft: { ...draft, mate: { ...m, ...patch } } });
  const name = (id?: Id) => asm.instances.find((i) => i.id === id)?.name ?? "";
  const slot = (side: "a" | "b", label: string) => {
    const s = m[side];
    return (
      <button className={`asm-slot ${picking === side ? "active" : ""} ${s ? "filled" : ""}`} data-testid={`asm-slot-${side}`} onClick={() => asmUi().set({ picking: side })}>
        <span className="asm-slot-label">{label}</span>
        {s ? <span>{name(s.instance)} · {s.connector.label ?? "Connector"}</span> : <span className="muted">{picking === side ? "Click a face or edge…" : "Not set"}</span>}
      </button>
    );
  };
  const dofs = MATE_DOFS[m.type];
  const valueOf = (d: MateDof) => { const tr = dofTrack(m, d); return tr ? evaluate(tr, time) : 0; };
  const setDof = (d: MateDof, v: number) => { const next = structuredClone(m) as AssemblyMate; setMateDof(next, d, v, time); set({ value: next.value, ...(next.dofs ? { dofs: next.dofs } : {}) }); };
  const setLimit = (d: MateDof, l: { min: number; max: number } | undefined) => { const next = structuredClone(m) as AssemblyMate; setDofLimit(next, d, l); set({ limits: next.limits, dofLimits: next.dofLimits }); };
  const field = (d: MateDof, label: string, v: number, on: (v: number) => void, testid?: string) => isAngleDof(d)
    ? <AngleField key={label} label={label} deg={v} onChange={on} {...(testid ? { testid } : {})} />
    : <LenField key={label} label={label} mm={v} units={asm.units} onChange={on} {...(testid ? { testid } : {})} allowNegative />;
  const hasLimits = dofs.some((d) => !!dofLimit(m, d));
  const keyed = dofs.some((d) => !!dofTrack(m, d)?.keyframes?.length);
  const closesLoop = !!sol.closing?.includes(m.id);
  return (
    <div className="cad-dialog" data-testid="asm-dialog" onKeyDown={(e) => { if (e.key === "Enter" && (e.target as HTMLElement).tagName !== "SELECT") commitMate(); }}>
      <div className="cad-dialog-head">
        <span className="cad-feat-ico">{MATE_ICONS[m.type]}</span>
        <input className="cad-dialog-name" value={m.name} onChange={(e) => set({ name: e.target.value })} />
      </div>
      <div className="cad-seg asm-types">{MATE_TYPES.map((t) => (
        <button key={t} className={m.type === t ? "active" : ""} data-testid={`asm-type-${t}`} title={MATE_HINTS[t]}
          onClick={() => { const next = ensureDofs({ ...structuredClone(m), type: t } as AssemblyMate); set({ type: t, value: next.value, ...(next.dofs ? { dofs: next.dofs } : {}) }); }}>{MATE_NAMES[t]}</button>
      ))}</div>
      {slot("a", "First")}
      {slot("b", "Second")}
      <p className="cad-hint">{MATE_HINTS[m.type]} Round edges and cylinders give their axis; flat faces their normal.</p>
      <label className="cad-check"><input type="checkbox" data-testid="asm-flip" checked={!!m.flip} onChange={(e) => set({ flip: e.target.checked || undefined })} />Flip (faces meet)</label>
      {dofs.map((d, i) => {
        const by = sol.followed?.[m.id]?.[d]; const rel = by ? asm.relations?.find((r) => r.id === by) : undefined;
        if (rel) return <p key={d} className="cad-hint" data-testid={`asm-followed-${d}`}>{dofLabel(m.type, d)} is set by {rel.name}: {isAngleDof(d) ? fmtAngle(sol.dofValues?.[m.id]?.[d] ?? 0) : fmtLen(sol.dofValues?.[m.id]?.[d] ?? 0, asm.units)}.</p>;
        return field(d, dofLabel(m.type, d), valueOf(d), (v) => setDof(d, v), i === 0 ? "asm-value" : `asm-value-${d}`);
      })}
      {dofs.length > 0 && (<>
        <label className="cad-check" title="Keep these values when this mate is part of a closed loop; the other mates in the loop move to follow">
          <input type="checkbox" data-testid="asm-drive" checked={!!m.drive} onChange={(e) => set({ drive: e.target.checked || undefined })} />Drive (keep in loops)
        </label>
        <label className="cad-check"><input type="checkbox" checked={hasLimits} onChange={(e) => { const next = structuredClone(m) as AssemblyMate; for (const d of dofs) setDofLimit(next, d, e.target.checked ? defaultLimits(d) : undefined); set({ limits: next.limits, dofLimits: next.dofLimits }); }} />Limits</label>
        {hasLimits && dofs.map((d) => {
          const l = dofLimit(m, d) ?? defaultLimits(d); const n = dofs.length > 1 ? `${dofLabel(m.type, d)} ` : "";
          return <div key={d} className="asm-limits">
            {field(d, `${n}min`, l.min, (min) => setLimit(d, { ...l, min }))}
            {field(d, `${n}max`, l.max, (max) => setLimit(d, { ...l, max }))}
          </div>;
        })}
        {closesLoop && !m.drive && <p className="cad-hint" data-testid="asm-loop-hint">This mate closes a loop, so its values follow the other mates. Tick Drive to set them here instead.</p>}
        {keyed && <p className="cad-hint">Animated: changing a value keys it at {flicksToSeconds(time).toFixed(2)} s.</p>}
      </>)}
      <div className="cad-dialog-foot">
        <button className="btn" onClick={() => asmUi().set({ draft: null, picking: null })}>Cancel</button>
        <button className="btn primary" data-testid="asm-ok" disabled={!draftComplete(draft)} onClick={commitMate}>{draft.isNew ? "Add" : "Apply"} ✓</button>
      </div>
    </div>
  );
}

/* ---------------- viewport ---------------- */

function AsmViewport({ asm, sol }: { asm: AssemblyDoc; sol: Sol }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<AsmView | null>(null);
  const parts = useEditor((s) => s.project.parts);
  const selected = useAsm((s) => s.selected);
  const mateSel = useAsm((s) => s.mateSel);
  const draft = useAsm((s) => s.draft);
  const fitNonce = useAsm((s) => s.fitNonce);
  const viewReq = useAsm((s) => s.view);
  const nBuilds = useAsm((s) => s.builds);
  const [hover, setHover] = useState<AsmPick | null>(null);
  const [tick, setTick] = useState(0);
  /** Floating groups move rigidly; mated parts move through their mates (grab point in part space). */
  const drag = useRef<{ kind: "free"; id: Id; start: Vec3; from: Vec3; moved: boolean } | { kind: "mates"; id: Id; grab: Vec3; start: Vec3; moved: boolean } | null>(null);

  useEffect(() => {
    const v = new AsmView(host.current!); view.current = v;
    v.onChange = () => setTick((t) => t + 1);
    (window as unknown as { __asmView?: AsmView }).__asmView = v;
    (window as unknown as { __asmState?: typeof useAsm.getState }).__asmState = useAsm.getState;
    return () => { v.dispose(); view.current = null; };
  }, []);

  const items = useMemo(() => asm.instances.map((i) => {
    const part = parts?.find((p) => p.id === i.partId);
    return { id: i.id, build: buildOf(part), pose: sol.poses[i.id]!, color: i.color ?? part?.color ?? "#9aa4ae", hidden: i.hidden, grounded: sol.grounded.includes(i.id) };
  }), [asm, parts, sol, nBuilds]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { view.current?.setItems(items, new Set(selected)); }, [items, selected]);
  const firstFit = useRef(false);
  useEffect(() => { if (!firstFit.current && items.some((i) => i.build?.bodies.length)) { firstFit.current = true; view.current?.fit(); } }, [items]);
  useEffect(() => { if (fitNonce) view.current?.fit(); }, [fitNonce]);
  useEffect(() => { if (viewReq) view.current?.setView(viewReq.dir); }, [viewReq]);

  // Connector triads: the mate dialog's picks, or the selected mate.
  useEffect(() => {
    const v = view.current; if (!v) return;
    const m = draft?.mate ?? asm.mates.find((x) => x.id === mateSel);
    const list = m ? ([m.a, m.b].filter(Boolean) as MateSide[]).map((s, k) => ({ pose: sol.poses[s.instance]!, connector: s.connector, strong: k === 0 })).filter((x) => x.pose) : [];
    v.setTriads(list);
    v.setHighlights(hover ? [{ pick: hover, color: COLORS.hover }] : []);
  }, [draft, mateSel, asm, sol, hover, tick]);

  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const v = view.current; if (!v) return;
    try { (e.target as HTMLElement).setPointerCapture?.(e.pointerId); } catch { /* synthetic events */ }
    if (asmUi().draft) {
      const p = v.pick(e.clientX, e.clientY); if (!p) return;
      const err = pickSide(p); if (err) ed().toast("warning", err);
      return;
    }
    const hit0 = v.pickPoint(e.clientX, e.clientY);
    const id = hit0?.instance ?? null;
    if (!hit0 || !id) { asmUi().set({ selected: [], mateSel: null }); return; }
    const s = asmUi();
    asmUi().set({ mateSel: null, selected: e.shiftKey || e.ctrlKey || e.metaKey ? (s.selected.includes(id) ? s.selected.filter((x) => x !== id) : [...s.selected, id]) : [id] });
    // Free instances drag in the view plane.
    if (sol.floating.includes(id) && !asm.instances.find((i) => i.id === id)?.fixed) {
      const root = sol.rootOf[id]!; const at = sol.poses[root]!.p;
      const hit = v.viewPlaneHit(e.clientX, e.clientY, at);
      if (hit) { drag.current = { kind: "free", id: root, start: hit, from: [...asm.instances.find((i) => i.id === root)!.pose.p] as Vec3, moved: false }; ed().beginGesture(); }
      return;
    }
    // Mated parts drag through their mates: the grabbed point follows the cursor in the view
    // plane as closely as the mates allow (Onshape-style), loops stay closed.
    if (sol.grounded.includes(id) && !asm.instances.find((i) => i.id === id)?.fixed && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      drag.current = { kind: "mates", id, grab: hit0.local, start: hit0.world, moved: false }; ed().beginGesture();
    }
  };
  const dragMates = (d: { id: Id; grab: Vec3 }, target: Vec3): boolean => {
    const asmId = asm.id; const cur = ed().project.assemblies?.find((x) => x.id === asmId); if (!cur) return false;
    const t = asmUi().time;
    const r = dragAssembly(cur, t, d.id, d.grab, target);
    if (!r || !Object.keys(r.values).length) return false;
    ed().applyTransient((dd) => {
      const a = dd.assemblies?.find((x) => x.id === asmId); if (!a) return;
      for (const [mid, vals] of Object.entries(r.values)) {
        const m = a.mates.find((x) => x.id === mid); if (!m) continue;
        for (const [dof, v] of Object.entries(vals)) setMateDof(m, dof as MateDof, v!, t);
      }
    });
    return true;
  };
  const onMove = (e: React.PointerEvent) => {
    const v = view.current; if (!v) return;
    const d = drag.current;
    if (d?.kind === "mates") {
      const hit = v.viewPlaneHit(e.clientX, e.clientY, d.start); if (!hit) return;
      if (dragMates(d, hit)) d.moved = true;
      return;
    }
    if (d) {
      const hit = v.viewPlaneHit(e.clientX, e.clientY, d.start); if (!hit) return;
      d.moved = true;
      const p: Vec3 = [d.from[0] + hit[0] - d.start[0], d.from[1] + hit[1] - d.start[1], d.from[2] + hit[2] - d.start[2]];
      const asmId = asm.id;
      ed().applyTransient((dd) => { const a = dd.assemblies?.find((x) => x.id === asmId); const i = a?.instances.find((x) => x.id === d.id); if (i) i.pose = { ...i.pose, p }; });
      return;
    }
    if (e.buttons) return;
    const p = asmUi().draft ? v.pick(e.clientX, e.clientY) : null;
    if (p?.instance !== hover?.instance || p?.index !== hover?.index || p?.kind !== hover?.kind) setHover(p);
  };
  const onUp = () => {
    const d = drag.current; if (!d) return; drag.current = null;
    if (d.moved) ed().commitGesture(d.kind === "mates" ? "Drag mates" : "Move instance"); else ed().cancelGesture();
  };

  return (
    <div className="cad-viewport" ref={host} data-testid="asm-viewport" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onContextMenu={(e) => e.preventDefault()}>
      <div className="cad-status subtle">
        {draft ? "Click a flat face, a cylinder or a round edge on each part" : "Click to select · drag a part to move it (mated parts move along their mates) · right-drag orbit · middle-drag pan · wheel zoom"}
      </div>
    </div>
  );
}

/* ---------------- animation strip ---------------- */

function AnimStrip({ asm }: { asm: AssemblyDoc }) {
  const time = useAsm((s) => s.time);
  const playing = useAsm((s) => s.playing);
  const dur = asm.duration ?? 5 * FLICKS_PER_SECOND;
  const keys = useMemo(() => [...new Set(asm.mates.flatMap((m) => (m.suppressed ? [] : mateKeyTimes(m))))].sort((a, b) => a - b), [asm]);
  const seek = (t: number) => asmUi().set({ time: Math.max(0, Math.min(dur, Math.round(t))) });
  const prevKey = () => { const k = [...keys].reverse().find((x) => x < time - 1); if (k !== undefined) seek(k); };
  const nextKey = () => { const k = keys.find((x) => x > time + 1); if (k !== undefined) seek(k); };
  return (
    <div className="asm-anim" data-testid="asm-anim">
      <button className="cad-tool small" title="Previous key" onClick={prevKey}>◀◆</button>
      <button className="cad-tool small" data-testid="asm-play" title="Play the mate animation" onClick={() => asmUi().set({ playing: !playing, ...(!playing && time >= dur ? { time: 0 } : {}) })}>{playing ? "Pause" : "Play"}</button>
      <button className="cad-tool small" title="Next key" onClick={nextKey}>◆▶</button>
      <span className="asm-time" data-testid="asm-time">{flicksToSeconds(time).toFixed(2)} s</span>
      <div className="asm-track">
        <input type="range" min={0} max={dur} step={FLICKS_PER_SECOND / 100} value={time} data-testid="asm-scrub" onChange={(e) => { asmUi().set({ playing: false }); seek(Number(e.target.value)); }} />
        {keys.map((k) => <span key={k} className="asm-tick" style={{ left: `${(k / dur) * 100}%` }} title={`${flicksToSeconds(k).toFixed(2)} s`} onClick={() => seek(k)} />)}
      </div>
      <label className="asm-dur" title="Length of the mate animation">
        <input type="number" min={0.5} max={600} step={0.5} value={Number(flicksToSeconds(dur).toFixed(2))}
          onChange={(e) => { const s = Number(e.target.value); if (s > 0) editAssembly("Animation length", (a) => { a.duration = secondsToFlicks(s); }, "asm-duration"); }} /> s
      </label>
    </div>
  );
}

function usePlayback(asm: AssemblyDoc) {
  const playing = useAsm((s) => s.playing);
  const dur = asm.duration ?? 5 * FLICKS_PER_SECOND;
  useEffect(() => {
    if (!playing) return;
    let raf = 0; let last = performance.now();
    const step = (now: number) => {
      const dt = (now - last) / 1000; last = now;
      const t = asmUi().time + secondsToFlicks(dt);
      asmUi().set({ time: t >= dur ? t % dur : t });
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, dur]);
}

/* ---------------- keys ---------------- */

function useAsmKeys() {
  useEffect(() => pushKeyHandler((combo) => {
    if (ed().workspace !== "cad" || !activeAssembly()) return false;
    const s = asmUi();
    if (combo === "escape") { if (s.draft) s.set({ draft: null, picking: null }); else if (s.relDraft) s.set({ relDraft: null }); else s.set({ selected: [], mateSel: null, relSel: null }); return true; }
    if (combo === "enter" && s.draft) { commitMate(); return true; }
    if (combo === "enter" && s.relDraft) { commitRelation(); return true; }
    if ((combo === "delete" || combo === "backspace") && !s.draft && !s.relDraft) { deleteSelection(); return true; }
    if (combo === "shift+g") { openRelation("gear"); return true; }
    if (combo === "shift+f") { openMate("fastened"); return true; }
    if (combo === "shift+r") { openMate("revolute"); return true; }
    if (combo === "shift+d") { openMate("slider"); return true; }
    if (combo === "shift+c") { openMate("cylindrical"); return true; }
    if (combo === "shift+p") { openMate("planar"); return true; }
    if (combo === "shift+b") { openMate("ball"); return true; }
    if (combo === "f") { s.set({ fitNonce: Date.now() }); return true; }
    if (combo === "shift+7") { s.set({ view: { nonce: Date.now(), dir: "iso" } }); return true; }
    if (combo === "space") { s.set({ playing: !s.playing }); return true; }
    if (combo === "i") {
      const parts = ed().project.parts ?? [];
      const r = document.querySelector("[data-testid=asm-insert]")?.getBoundingClientRect();
      if (r && parts.length) showContextMenu({ clientX: r.left, clientY: r.bottom, preventDefault: () => undefined }, parts.map((p) => ({ label: p.name, onClick: () => insertPart(p.id) })));
      return true;
    }
    if (combo === "ctrl+z" || combo === "ctrl+shift+z" || combo === "ctrl+y") return false;
    return /^[a-z]$/.test(combo);
  }), []);
}

export const _asmTest = { newAssemblyDoc, insertPart, openMate, pickSide, commitMate, openRelation, commitRelation, exportAssemblyFile, sendAssemblyTo3D, assemblyItems, deleteSelection };
(window as unknown as { __asmTest?: typeof _asmTest }).__asmTest = _asmTest;
