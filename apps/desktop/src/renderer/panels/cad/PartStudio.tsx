/**
 * CAD Part Studio (Onshape-style): feature list on the left, viewport in the middle, feature
 * dialog on the right, sketch toolbar on top. Documents live in project.parts; geometry is
 * rebuilt by the engine's OpenCascade worker.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CadFeature, CadPlane, CadPlaneRef, CadSketchFeature, PartDoc, SketchConstraint, Vec3 } from "@apex/contract";
import { useEditor } from "../../state/store";
import { engine } from "../../engine";
import { importPaths } from "../../commands";
import { pushKeyHandler } from "../../shortcuts";
import { showContextMenu } from "../../ui/common";
import { measure } from "../../model/cad-solver";
import { useCad, faceRef, type ModelPick, type SketchTool } from "./cad-state";
import { AssemblyStudio, newAssemblyDoc } from "./AssemblyStudio";
import { CadView, curvePolyline } from "./cad-view";
import {
  addConstraint, addPoint, applicableConstraints, applyToSelection, cross, defaultFeature, deleteEntities, dimensionFor,
  fmtAngle, fmtLen, newPart, newSketch, originPoint, parseAngle, parseLength, planeLabel, planeToWorld, resolve, resolvePlane, typeName, uid,
  type SketchGeom,
} from "./cad-model";

const ed = () => useEditor.getState();
const cad = () => useCad.getState();

/* ---------------- document access ---------------- */

export function activePart(): PartDoc | null {
  const parts = ed().project.parts ?? [];
  return parts.find((p) => p.id === cad().activePartId) ?? parts[0] ?? null;
}
export function editPart(label: string, recipe: (p: PartDoc) => void, mergeKey?: string) {
  const id = activePart()?.id; if (!id) return;
  ed().apply(label, (d) => { const p = d.parts?.find((x) => x.id === id); if (p) recipe(p); }, mergeKey);
}
function sketchOf(part: PartDoc | null, id: string | null): CadSketchFeature | null {
  const f = part?.features.find((x) => x.id === id); return f && f.type === "sketch" ? f : null;
}
/** Solve and store a sketch change as one undo step. */
function editSketch(label: string, fn: (g: SketchGeom) => SketchGeom, mergeKey?: string) {
  const part = activePart(); const sk = sketchOf(part, cad().sketchId); if (!sk) return;
  const g = fn({ points: sk.points, curves: sk.curves, constraints: sk.constraints });
  const { geom } = resolve(g);
  editPart(label, (p) => { const f = p.features.find((x) => x.id === sk.id); if (f && f.type === "sketch") { f.points = geom.points; f.curves = geom.curves; f.constraints = geom.constraints; } }, mergeKey);
}

export function newPartStudio() {
  const n = (ed().project.parts?.length ?? 0) + 1;
  const p = newPart(`Part Studio ${n}`);
  ed().apply("New Part Studio", (d) => { (d.parts ??= []).push(p); });
  cad().set({ activePartId: p.id, sketchId: null, draft: null, modelSel: [], sketchSel: [] });
}

function startSketch(plane: CadPlaneRef) {
  let part = activePart();
  if (!part) { newPartStudio(); part = activePart(); }
  if (!part) return;
  const sk = newSketch(part, plane);
  const at = part.rollback ?? part.features.length;
  editPart(`New ${sk.name}`, (p) => { p.features.splice(at, 0, sk); if (p.rollback !== undefined) p.rollback++; });
  cad().set({ sketchId: sk.id, tool: "line", sketchSel: [], modelSel: [], draft: null, view: { nonce: Date.now(), dir: "normal" } });
}

export function finishSketch() { cad().set({ sketchId: null, tool: "select", sketchSel: [], dimEdit: null }); }

function openFeature(t: Exclude<CadFeature["type"], "sketch">) {
  const part = activePart(); if (!part) return;
  const f = defaultFeature(part, t);
  const sel = cad().modelSel;
  if ((f.type === "fillet" || f.type === "chamfer") && sel.length) f.edges = sel.filter((m) => m.kind === "edge").map((m) => ({ p: m.p }));
  if (f.type === "shell" && sel.length) f.faces = sel.filter((m) => m.kind === "face").map(faceRef);
  cad().set({ draft: { feature: f, index: part.rollback ?? part.features.length, isNew: true }, sketchId: null, modelSel: [] });
}

function editFeature(id: string) {
  const part = activePart(); if (!part) return;
  const i = part.features.findIndex((f) => f.id === id); const f = part.features[i]; if (!f) return;
  if (f.type === "sketch") { cad().set({ sketchId: f.id, tool: "select", draft: null, sketchSel: [], view: { nonce: Date.now(), dir: "normal" } }); return; }
  cad().set({ draft: { feature: structuredClone(f), index: i, isNew: false }, sketchId: null, modelSel: [] });
}

function commitDraft() {
  const d = cad().draft; if (!d) return;
  editPart(d.isNew ? `Add ${d.feature.name}` : `Edit ${d.feature.name}`, (p) => {
    if (d.isNew) { p.features.splice(d.index, 0, d.feature); if (p.rollback !== undefined) p.rollback++; }
    else p.features[d.index] = d.feature;
  });
  cad().set({ draft: null, modelSel: [] });
}

/* ---------------- export ---------------- */

export async function exportActive(format: "step" | "stl") {
  const part = activePart(); if (!part || !engine.cad) return;
  const ext = format === "step" ? "step" : "stl";
  const base = ed().projectPath?.replace(/[\\/][^\\/]*$/, "") ?? await window.apex.getDefaultExportDir();
  const def = await window.apex.pathResolve(base, `${part.name}.${ext}`);
  const path = await window.apex.saveFileDialog({ title: `Export ${format.toUpperCase()}`, defaultPath: def, filters: [{ name: format.toUpperCase(), extensions: format === "step" ? ["step", "stp"] : ["stl"] }] });
  if (!path) return;
  try {
    const bytes = await engine.cad.exportPart(part, format, { unit: part.units, tolerance: 0.01 });
    await window.apex.writeBinaryFile(path, bytes);
    cad().set({ lastExport: { format, at: Date.now() } });
    if (format === "step") {
      // Read the file back and compare with the model so the user knows it's exact.
      const m = await engine.cad.measureStep(bytes);
      const vol = (cad().build?.bodies ?? []).reduce((s, b) => s + b.volume, 0);
      const ok = vol > 0 && Math.abs(m.volume - vol) / vol < 1e-6;
      ed().toast(ok ? "success" : "warning", ok ? `Exported and verified: ${part.name}.step` : `Exported ${part.name}.step, but its volume differs from the model`, path);
    } else ed().toast("success", `Exported ${part.name}.stl`, path);
  } catch (err) { ed().toast("error", `Export failed: ${(err as Error).message}`); }
}

async function sendToScene() {
  const part = activePart(); if (!part || !engine.cad) return;
  try {
    const base = ed().projectPath?.replace(/[\\/][^\\/]*$/, "") ?? await window.apex.getDefaultExportDir();
    const path = await window.apex.pathResolve(base, "Parts", `${part.name}.step`);
    const bytes = await engine.cad.exportPart(part, "step", { unit: "mm" });
    await window.apex.writeBinaryFile(path, bytes);
    await importPaths([path]);
    ed().toast("success", `${part.name} added to Media`, "Drag it into a 3D scene. Re-send after changes to update it.");
  } catch (err) { ed().toast("error", `Couldn't send the part: ${(err as Error).message}`); }
}

/* ---------------- component ---------------- */

export function PartStudio() {
  const parts = useEditor((s) => s.project.parts) ?? [];
  const asmId = useCad((s) => s.activeAssemblyId);
  const asm = useEditor((s) => s.project.assemblies?.find((a) => a.id === asmId));
  if (asm) return <AssemblyStudio asm={asm} />;
  return <PartStudioInner parts={parts} />;
}

function PartStudioInner({ parts }: { parts: PartDoc[] }) {
  const activeId = useCad((s) => s.activePartId);
  const part = parts.find((p) => p.id === activeId) ?? parts[0] ?? null;
  const sketchId = useCad((s) => s.sketchId);
  const draft = useCad((s) => s.draft);

  useEffect(() => { if (part && part.id !== activeId) cad().set({ activePartId: part.id }); }, [part, activeId]);

  // Rebuild (with the open feature dialog's draft as a live preview).
  const previewPart = useMemo<PartDoc | null>(() => {
    if (!part) return null;
    if (!draft) return part;
    const feats = part.features.slice(0, draft.index);
    return { ...part, features: [...feats, draft.feature], rollback: undefined };
  }, [part, draft]);
  useEffect(() => {
    if (!previewPart || !engine.cad) { cad().set({ build: null }); return; }
    let live = true; cad().set({ building: true });
    const t = setTimeout(() => {
      engine.cad!.rebuild(previewPart).then((r) => { if (live) cad().set({ build: r, building: false }); })
        .catch((e: Error) => { if (live && e.message !== "superseded") { cad().set({ building: false }); ed().toast("error", `CAD: ${e.message}`); } });
    }, 60);
    return () => { live = false; clearTimeout(t); };
  }, [previewPart]);

  useCadKeys();

  if (!parts.length) {
    return (
      <div className="cad-empty">
        <div className="cad-empty-card">
          <h2>Part Studio</h2>
          <p>Model exact parts with sketches and features, then export STEP for machining or STL for printing.</p>
          <button className="btn primary" data-testid="cad-new" onClick={newPartStudio}>New Part Studio</button>
          {(useEditor.getState().project.assemblies?.length ?? 0) > 0 && <button className="btn" onClick={() => cad().set({ activeAssemblyId: useEditor.getState().project.assemblies![0]!.id })}>Open assemblies</button>}
        </div>
      </div>
    );
  }
  return (
    <div className="cad">
      <CadToolbar part={part!} />
      <div className="cad-body">
        <div className="cad-left">
          <PartTabs parts={parts} active={part!.id} />
          <FeatureList part={part!} />
          <MassProps part={part!} />
        </div>
        <div className="cad-center"><Viewport part={part!} sketchId={sketchId} /></div>
        {draft && <FeatureDialog part={part!} />}
      </div>
    </div>
  );
}

/* ---------------- toolbar ---------------- */

function CadToolbar({ part }: { part: PartDoc }) {
  const sketchId = useCad((s) => s.sketchId);
  const tool = useCad((s) => s.tool);
  const construction = useCad((s) => s.construction);
  const sel = useCad((s) => s.sketchSel);
  const modelSel = useCad((s) => s.modelSel);
  const sk = sketchOf(part, sketchId);
  const T = (t: SketchTool, label: string, key: string) => (
    <button className={`cad-tool ${tool === t ? "active" : ""}`} data-testid={`cad-tool-${t}`} title={`${label} (${key})`} onClick={() => cad().set({ tool: t })}>{label}</button>
  );
  if (sk) {
    const opts = applicableConstraints(sk, sel);
    return (
      <div className="cad-toolbar">
        <span className="cad-mode">Sketch: {sk.name} on {planeLabel(sk.plane)}</span>
        {T("select", "Select", "Esc")}{T("line", "Line", "L")}{T("rect", "Rectangle", "R")}{T("circle", "Circle", "C")}{T("arc", "Arc", "A")}{T("point", "Point", "P")}{T("dimension", "Dimension", "D")}
        <button className={`cad-tool ${construction ? "active" : ""}`} title="Construction geometry (Q)" onClick={() => {
          if (sel.length) editSketch("Toggle construction", (g) => ({ ...g, curves: g.curves.map((c) => sel.includes(c.id) ? { ...c, construction: !c.construction } : c) }));
          else cad().set({ construction: !construction });
        }}>Construction</button>
        <span className="cad-sep" />
        {(["coincident", "horizontal", "vertical", "parallel", "perpendicular", "tangent", "equal", "midpoint", "fixed"] as const).map((t) => {
          const o = opts.find((x) => x.type === t || (t === "coincident" && x.type === "pointOnCurve"));
          const label = { coincident: "Coincident", horizontal: "Horizontal", vertical: "Vertical", parallel: "Parallel", perpendicular: "Perpendicular", tangent: "Tangent", equal: "Equal", midpoint: "Midpoint", fixed: "Fix" }[t];
          return <button key={t} className="cad-tool small" disabled={!o} title={o?.key ? `${label} (${o.key})` : label} onClick={() => o && editSketch(label, (g) => applyToSelection(g, sel, o.type))}>{label}</button>;
        })}
        <span className="spacer" />
        <button className="btn primary" data-testid="cad-sketch-done" title="Finish sketch (Enter)" onClick={finishSketch}>Done</button>
      </div>
    );
  }
  const face = modelSel.find((m) => m.kind === "face" && m.plane);
  return (
    <div className="cad-toolbar">
      <button className="cad-tool" data-testid="cad-sketch" title="New sketch on the selected face or plane, else Top (Shift+S)" onClick={() => sketchOnSelection(face)}>Sketch</button>
      <span className="cad-sep" />
      {([["extrude", "Extrude", "Shift+E"], ["revolve", "Revolve", "Shift+W"], ["fillet", "Fillet", "Shift+F"], ["chamfer", "Chamfer", "Shift+C"], ["shell", "Shell", "Shift+L"], ["hole", "Hole", "Shift+H"], ["pattern", "Pattern", "Shift+P"]] as const).map(([t, l, k]) => (
        <button key={t} className="cad-tool" data-testid={`cad-feat-${t}`} title={`${l} (${k})`} onClick={() => openFeature(t)}>{l}</button>
      ))}
      <span className="cad-sep" />
      <ViewButtons />
      <span className="spacer" />
      <select className="cad-units" value={part.units} title="Display units (geometry is stored exactly in mm)" onChange={(e) => editPart("Change units", (p) => { p.units = e.target.value as PartDoc["units"]; })}>
        <option value="mm">mm</option><option value="in">inch</option>
      </select>
      <button className="btn" data-testid="cad-export-step" onClick={() => void exportActive("step")}>Export STEP</button>
      <button className="btn" data-testid="cad-export-stl" onClick={() => void exportActive("stl")}>Export STL</button>
      <button className="btn" title="Export to the project's Parts folder and add it to Media for 3D scenes" onClick={() => void sendToScene()}>Send to 3D</button>
    </div>
  );
}

function ViewButtons() {
  const v = (dir: "top" | "front" | "right" | "iso" | "normal") => cad().set({ view: { nonce: Date.now(), dir } });
  return (<>
    <button className="cad-tool small" onClick={() => v("top")}>Top</button>
    <button className="cad-tool small" onClick={() => v("front")}>Front</button>
    <button className="cad-tool small" onClick={() => v("right")}>Right</button>
    <button className="cad-tool small" onClick={() => v("iso")}>Iso</button>
    <button className="cad-tool small" title="Fit (F)" onClick={() => cad().set({ fitNonce: Date.now() })}>Fit</button>
  </>);
}

function sketchOnSelection(face?: ModelPick) {
  if (face?.plane) {
    // Snap the face origin onto the face plane at its centre; x along the plane's own x.
    startSketch({ kind: "frame", plane: face.plane, label: "Face" });
  } else startSketch({ kind: "std", name: "Top" });
}

/* ---------------- parts + features ---------------- */

export function PartTabs({ parts, active }: { parts: PartDoc[]; active: string }) {
  const assemblies = useEditor((s) => s.project.assemblies) ?? [];
  const renameAsm = (id: string, name: string) => { const n = window.prompt("Assembly name", name); if (n?.trim()) ed().apply("Rename Assembly", (d) => { const x = d.assemblies?.find((q) => q.id === id); if (x) x.name = n.trim(); }); };
  return (
    <div className="cad-parts">
      {parts.map((p) => (
        <button key={p.id} className={`cad-part ${p.id === active ? "active" : ""}`} onClick={() => cad().set({ activePartId: p.id, activeAssemblyId: null, sketchId: null, draft: null, modelSel: [] })}
          onDoubleClick={() => { const n = window.prompt("Part Studio name", p.name); if (n?.trim()) ed().apply("Rename Part Studio", (d) => { const x = d.parts?.find((q) => q.id === p.id); if (x) x.name = n.trim(); }); }}
          onContextMenu={(e) => showContextMenu(e, [
            { label: "Rename…", onClick: () => { const n = window.prompt("Part Studio name", p.name); if (n?.trim()) ed().apply("Rename Part Studio", (d) => { const x = d.parts?.find((q) => q.id === p.id); if (x) x.name = n.trim(); }); } },
            { label: "Duplicate", onClick: () => ed().apply("Duplicate Part Studio", (d) => { const src = d.parts?.find((q) => q.id === p.id); if (src) d.parts!.push({ ...structuredClone(JSON.parse(JSON.stringify(src))), id: uid("part"), name: `${src.name} copy` }); }) },
            { separator: true },
            { label: "Delete", onClick: () => { if (window.confirm(`Delete ${p.name}?`)) { ed().apply("Delete Part Studio", (d) => { d.parts = d.parts?.filter((q) => q.id !== p.id); }); cad().set({ activePartId: null }); } } },
          ])}>{p.name}</button>
      ))}
      <button className="cad-part add" title="New Part Studio" onClick={newPartStudio}>+</button>
      {assemblies.map((a) => (
        <button key={a.id} className={`cad-part asm ${a.id === active ? "active" : ""}`} data-testid="cad-asm-tab" title="Assembly" onClick={() => cad().set({ activeAssemblyId: a.id, sketchId: null, draft: null, modelSel: [] })}
          onDoubleClick={() => renameAsm(a.id, a.name)}
          onContextMenu={(e) => showContextMenu(e, [
            { label: "Rename…", onClick: () => renameAsm(a.id, a.name) },
            { label: "Duplicate", onClick: () => ed().apply("Duplicate Assembly", (d) => { const src = d.assemblies?.find((q) => q.id === a.id); if (src) { const copy = JSON.parse(JSON.stringify(src)) as typeof src; delete copy.sent; d.assemblies!.push({ ...copy, id: uid("asm"), name: `${src.name} copy` }); } }) },
            { separator: true },
            { label: "Delete", onClick: () => { if (window.confirm(`Delete ${a.name}?`)) { ed().apply("Delete Assembly", (d) => { d.assemblies = d.assemblies?.filter((q) => q.id !== a.id); }); cad().set({ activeAssemblyId: null }); } } },
          ])}><span className="asm-tab-ico">⚙</span>{a.name}</button>
      ))}
      <button className="cad-part add" data-testid="cad-new-asm" title="New Assembly" onClick={() => { newAssemblyDoc(); }}>+ Assembly</button>
    </div>
  );
}

function FeatureList({ part }: { part: PartDoc }) {
  const errors = useCad((s) => s.build?.errors) ?? {};
  const sketchId = useCad((s) => s.sketchId);
  const draft = useCad((s) => s.draft);
  const rb = part.rollback ?? part.features.length;
  const plane = (name: "Top" | "Front" | "Right") => (
    <div className="cad-feat plane" title={`Double-click to sketch on ${name}`} onDoubleClick={() => startSketch({ kind: "std", name })}
      onContextMenu={(e) => showContextMenu(e, [{ label: `New sketch on ${name}`, onClick: () => startSketch({ kind: "std", name }) }])}>
      <span className="cad-feat-ico">▱</span>{name}
    </div>
  );
  const roll = (n: number) => editPart("Move rollback bar", (p) => { p.rollback = n >= p.features.length ? undefined : n; });
  return (
    <div className="cad-features" data-testid="cad-features">
      <div className="cad-feat plane"><span className="cad-feat-ico">⊕</span>Origin</div>
      {plane("Top")}{plane("Front")}{plane("Right")}
      {part.features.map((f, i) => (
        <div key={f.id}>
          {i === rb && <RollbackBar onDrop={() => roll(i)} />}
          <div className={`cad-feat ${i >= rb ? "rolled" : ""} ${f.suppressed ? "suppressed" : ""} ${errors[f.id] ? "error" : ""} ${sketchId === f.id || (draft && !draft.isNew && draft.index === i) ? "editing" : ""}`}
            data-testid={`cad-feat-row-${f.type}`} title={errors[f.id] ?? `Double-click to edit ${f.name}`}
            onDoubleClick={() => editFeature(f.id)}
            onContextMenu={(e) => showContextMenu(e, [
              { label: "Edit", onClick: () => editFeature(f.id) },
              { label: "Rename…", onClick: () => { const n = window.prompt("Feature name", f.name); if (n?.trim()) editPart("Rename feature", (p) => { p.features[i]!.name = n.trim(); }); } },
              { label: f.suppressed ? "Unsuppress" : "Suppress", onClick: () => editPart(f.suppressed ? "Unsuppress" : "Suppress", (p) => { p.features[i]!.suppressed = !f.suppressed || undefined; }) },
              { label: "Roll back to here", onClick: () => roll(i) },
              { label: "Roll to end", onClick: () => roll(part.features.length) },
              { separator: true },
              { label: "Delete", onClick: () => deleteFeature(part, i) },
            ])}>
            <span className="cad-feat-ico">{ICONS[f.type]}</span>{f.name}
            {errors[f.id] && <span className="cad-feat-err">!</span>}
          </div>
        </div>
      ))}
      {rb >= part.features.length && <RollbackBar onDrop={() => roll(part.features.length)} />}
    </div>
  );
}
const ICONS: Record<CadFeature["type"], string> = { sketch: "✎", extrude: "⬒", revolve: "↻", fillet: "◜", chamfer: "◸", shell: "▢", hole: "◎", pattern: "⁂" };

function RollbackBar({ onDrop }: { onDrop: () => void }) {
  return <div className="cad-rollback" title="Rollback bar: right-click a feature and choose Roll back to here" onClick={onDrop} />;
}

function deleteFeature(part: PartDoc, i: number) {
  const f = part.features[i]!;
  const users = part.features.filter((x) => ("sketch" in x && x.sketch === f.id) || (x.type === "pattern" && x.features.includes(f.id)));
  if (users.length && !window.confirm(`${users.map((u) => u.name).join(", ")} use ${f.name}. Delete it anyway?`)) return;
  editPart(`Delete ${f.name}`, (p) => { p.features.splice(i, 1); if (p.rollback !== undefined && p.rollback > i) p.rollback--; });
  if (cad().sketchId === f.id) finishSketch();
}

function MassProps({ part }: { part: PartDoc }) {
  const build = useCad((s) => s.build); const building = useCad((s) => s.building);
  const bodies = build?.bodies ?? [];
  if (!bodies.length) return <div className="cad-mass">{building ? "Building…" : "No solid yet"}</div>;
  const vol = bodies.reduce((s, b) => s + b.volume, 0); const area = bodies.reduce((s, b) => s + b.area, 0);
  const min = [0, 1, 2].map((k) => Math.min(...bodies.map((b) => b.bbox.min[k]!))); const max = [0, 1, 2].map((k) => Math.max(...bodies.map((b) => b.bbox.max[k]!)));
  const inch = part.units === "in";
  const v = inch ? `${(vol / 16387.064).toFixed(4)} in³` : `${vol.toFixed(2)} mm³`;
  const a = inch ? `${(area / 645.16).toFixed(3)} in²` : `${area.toFixed(1)} mm²`;
  const dens = part.density;
  return (
    <div className="cad-mass" data-testid="cad-mass">
      <div><b>{bodies.length}</b> {bodies.length === 1 ? "part" : "parts"}{building ? " · building…" : build ? ` · ${Math.round(build.ms)} ms` : ""}</div>
      <div>Volume <b data-testid="cad-volume">{v}</b></div>
      <div>Area <b>{a}</b></div>
      <div>Size <b>{[0, 1, 2].map((k) => fmtLen(max[k]! - min[k]!, part.units, inch ? 3 : 2).replace(/ (mm|in)$/, "")).join(" × ")} {inch ? "in" : "mm"}</b></div>
      <label className="cad-mass-row">Material
        <input value={part.material ?? ""} placeholder="e.g. PLA" onChange={(e) => editPart("Material", (p) => { p.material = e.target.value || undefined; }, "cad-material")} />
        <input type="number" step="0.01" min="0" value={dens ?? ""} placeholder="g/cm³" title="Density g/cm³" onChange={(e) => editPart("Density", (p) => { const n = Number(e.target.value); p.density = n > 0 ? n : undefined; }, "cad-density")} />
      </label>
      {dens ? <div>Mass <b>{(vol / 1000 * dens).toFixed(2)} g</b></div> : null}
    </div>
  );
}

/* ---------------- feature dialog ---------------- */

function FeatureDialog({ part }: { part: PartDoc }) {
  const draft = useCad((s) => s.draft)!;
  const err = useCad((s) => s.build?.errors[draft.feature.id]);
  const f = draft.feature;
  const set = (patch: Partial<CadFeature>) => cad().set({ draft: { ...draft, feature: { ...f, ...patch } as CadFeature } });
  const sketches = part.features.slice(0, draft.index).filter((x): x is CadSketchFeature => x.type === "sketch");
  const L = (label: string, v: number, onV: (mm: number) => void, testid?: string) => <LenField label={label} mm={v} units={part.units} onChange={onV} testid={testid} />;
  const sketchPick = (value: string, onV: (id: string) => void) => (
    <label className="cad-field">Sketch
      <select value={value} onChange={(e) => onV(e.target.value)}>
        {!value && <option value="">Pick a sketch…</option>}
        {sketches.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
    </label>
  );
  const opPick = (value: string, onV: (v: "new" | "add" | "remove" | "intersect") => void) => (
    <div className="cad-seg">{(["new", "add", "remove", "intersect"] as const).map((o) => <button key={o} className={value === o ? "active" : ""} onClick={() => onV(o)}>{o === "new" ? "New" : o === "add" ? "Add" : o === "remove" ? "Remove" : "Intersect"}</button>)}</div>
  );
  let body: ReactNode = null;
  switch (f.type) {
    case "extrude": body = (<>
      {opPick(f.op, (op) => set({ op }))}
      {sketchPick(f.sketch, (sketch) => set({ sketch }))}
      <label className="cad-field">End
        <select value={f.end} onChange={(e) => set({ end: e.target.value as typeof f.end })}><option value="blind">Blind</option><option value="symmetric">Symmetric</option><option value="throughAll">Through all</option></select>
      </label>
      {f.end !== "throughAll" && L("Depth", f.depth, (depth) => set({ depth }), "cad-depth")}
      <label className="cad-check"><input type="checkbox" checked={!!f.flip} onChange={(e) => set({ flip: e.target.checked || undefined })} />Flip direction</label>
    </>); break;
    case "revolve": {
      const sk = sketches.find((s) => s.id === f.sketch);
      body = (<>
        {opPick(f.op, (op) => set({ op }))}
        {sketchPick(f.sketch, (sketch) => set({ sketch }))}
        <label className="cad-field">Axis
          <select value={f.axis} onChange={(e) => set({ axis: e.target.value })}>
            {!f.axis && <option value="">Pick a sketch line…</option>}
            {(sk?.curves ?? []).filter((c) => c.type === "line").map((c, i) => <option key={c.id} value={c.id}>{c.construction ? "Construction line" : "Line"} {i + 1}</option>)}
          </select>
        </label>
        <AngleField label="Angle" deg={f.angle} onChange={(angle) => set({ angle })} />
        <label className="cad-check"><input type="checkbox" checked={!!f.flip} onChange={(e) => set({ flip: e.target.checked || undefined })} />Flip direction</label>
      </>);
      break;
    }
    case "fillet": case "chamfer": body = (<>
      <p className="cad-hint">Click edges in the view to add or remove them. <b>{f.edges.length}</b> selected.</p>
      {f.type === "fillet" ? L("Radius", f.radius, (radius) => set({ radius }), "cad-radius") : L("Distance", f.distance, (distance) => set({ distance }), "cad-distance")}
    </>); break;
    case "shell": body = (<>
      <p className="cad-hint">Click the faces to remove (open). <b>{f.faces.length}</b> selected.</p>
      {L("Thickness", f.thickness, (thickness) => set({ thickness }))}
    </>); break;
    case "hole": {
      const sk = sketches.find((s) => s.id === f.sketch);
      const used = new Set(sk?.curves.flatMap((c) => c.type === "circle" ? [c.c] : c.type === "arc" ? [c.a, c.b, c.c] : [c.a, c.b]) ?? []);
      const n = sk ? (f.points?.length ?? sk.points.filter((p) => !p.construction && !used.has(p.id)).length) : 0;
      body = (<>
        {sketchPick(f.sketch, (sketch) => set({ sketch }))}
        <p className="cad-hint">Holes go at the sketch's standalone points ({n}).</p>
        <div className="cad-seg">{(["simple", "counterbore", "countersink"] as const).map((s) => <button key={s} className={f.style === s ? "active" : ""} onClick={() => set({ style: s })}>{s === "simple" ? "Simple" : s === "counterbore" ? "Counterbore" : "Countersink"}</button>)}</div>
        {L("Diameter", f.diameter, (diameter) => set({ diameter }), "cad-hole-d")}
        <label className="cad-field">End
          <select value={f.end} onChange={(e) => set({ end: e.target.value as typeof f.end })}><option value="blind">Blind</option><option value="throughAll">Through all</option></select>
        </label>
        {f.end === "blind" && L("Depth", f.depth, (depth) => set({ depth }))}
        <label className="cad-field">Direction
          <select value={f.flip === undefined ? "auto" : f.flip ? "along" : "against"} onChange={(e) => set({ flip: e.target.value === "auto" ? undefined : e.target.value === "along" })}>
            <option value="auto">Into the part</option><option value="against">Against sketch normal</option><option value="along">Along sketch normal</option>
          </select>
        </label>
        {f.style === "counterbore" && <>{L("C'bore diameter", f.cbDiameter ?? 0, (cbDiameter) => set({ cbDiameter }))}{L("C'bore depth", f.cbDepth ?? 0, (cbDepth) => set({ cbDepth }))}</>}
        {f.style === "countersink" && <>{L("C'sink diameter", f.csDiameter ?? 0, (csDiameter) => set({ csDiameter }))}<AngleField label="C'sink angle" deg={f.csAngle ?? 90} onChange={(csAngle) => set({ csAngle })} /></>}
      </>);
      break;
    }
    case "pattern": {
      const candidates = part.features.slice(0, draft.index).filter((x) => x.type === "extrude" || x.type === "revolve" || x.type === "hole");
      const axisOf = (v: Vec3 | undefined) => (v && Math.abs(v[0]) > 0.5 ? "x" : v && Math.abs(v[1]) > 0.5 ? "y" : "z");
      const dirVec = (a: string, neg = false): Vec3 => { const s = neg ? -1 : 1; return a === "x" ? [s, 0, 0] : a === "y" ? [0, s, 0] : [0, 0, s]; };
      body = (<>
        <div className="cad-seg"><button className={f.kind === "linear" ? "active" : ""} onClick={() => set({ kind: "linear" })}>Linear</button><button className={f.kind === "circular" ? "active" : ""} onClick={() => set({ kind: "circular" })}>Circular</button></div>
        <div className="cad-field col">Features to repeat
          {candidates.length ? candidates.map((c) => (
            <label key={c.id} className="cad-check"><input type="checkbox" checked={f.features.includes(c.id)} onChange={(e) => set({ features: e.target.checked ? [...f.features, c.id] : f.features.filter((x) => x !== c.id) })} />{c.name}</label>
          )) : <span className="cad-hint">Make an extrude, revolve or hole first.</span>}
        </div>
        <label className="cad-field">Count<input type="number" min={2} max={500} value={f.count} onChange={(e) => set({ count: Math.max(2, Math.round(Number(e.target.value) || 2)) })} /></label>
        {f.kind === "linear" ? (<>
          <label className="cad-field">Direction
            <select value={axisOf(f.direction) + ((f.direction?.find((x) => Math.abs(x) > 0.5) ?? 1) < 0 ? "-" : "")} onChange={(e) => set({ direction: dirVec(e.target.value[0]!, e.target.value.endsWith("-")) })}>
              <option value="x">+X</option><option value="x-">−X</option><option value="y">+Y</option><option value="y-">−Y</option><option value="z">+Z</option><option value="z-">−Z</option>
            </select>
          </label>
          {L("Spacing", f.spacing ?? 10, (spacing) => set({ spacing }), "cad-spacing")}
        </>) : (<>
          <label className="cad-field">Axis
            <select value={axisOf(f.axis?.dir)} onChange={(e) => set({ axis: { origin: [0, 0, 0], dir: dirVec(e.target.value) } })}><option value="z">Z (through origin)</option><option value="x">X</option><option value="y">Y</option></select>
          </label>
          <AngleField label="Total angle" deg={f.angle ?? 360} onChange={(angle) => set({ angle })} />
        </>)}
      </>);
      break;
    }
  }
  return (
    <div className="cad-dialog" data-testid="cad-dialog" onKeyDown={(e) => { if (e.key === "Enter" && (e.target as HTMLElement).tagName !== "SELECT") commitDraft(); }}>
      <div className="cad-dialog-head">
        <span className="cad-feat-ico">{ICONS[f.type]}</span>
        <input className="cad-dialog-name" value={f.name} onChange={(e) => set({ name: e.target.value })} />
      </div>
      {body}
      {err && <div className="cad-error">{err}</div>}
      <div className="cad-dialog-foot">
        <button className="btn" onClick={() => cad().set({ draft: null, modelSel: [] })}>Cancel</button>
        <button className="btn primary" data-testid="cad-ok" onClick={commitDraft}>{draft.isNew ? "Add" : "Apply"} ✓</button>
      </div>
    </div>
  );
}

export function LenField({ label, mm, units, onChange, testid, allowNegative }: { label: string; mm: number; units: PartDoc["units"]; onChange: (mm: number) => void; testid?: string; allowNegative?: boolean }) {
  const [text, setText] = useState(fmtLen(mm, units)); const [bad, setBad] = useState(false);
  useEffect(() => { setText(fmtLen(mm, units)); setBad(false); }, [mm, units]);
  const commit = () => { const v = parseLength(text, units); if (v === null || !Number.isFinite(v) || (!allowNegative && !(v >= 0))) { setBad(true); return; } setBad(false); if (Math.abs(v - mm) > 1e-12) onChange(v); else setText(fmtLen(mm, units)); };
  return (
    <label className="cad-field">{label}
      <input className={bad ? "bad" : ""} data-testid={testid} value={text} onChange={(e) => setText(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === "Enter") { e.stopPropagation(); commit(); } }} title="Type a value, with units if you like: 12.7 mm, 0.5 in, 1/4&quot;, 2*6.35" />
    </label>
  );
}
export function AngleField({ label, deg, onChange, testid }: { label: string; deg: number; onChange: (d: number) => void; testid?: string }) {
  const [text, setText] = useState(fmtAngle(deg));
  useEffect(() => setText(fmtAngle(deg)), [deg]);
  const commit = () => { const v = parseAngle(text.replace("°", "")); if (v !== null) onChange(v); else setText(fmtAngle(deg)); };
  return <label className="cad-field">{label}<input data-testid={testid} value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") { e.stopPropagation(); commit(); } }} /></label>;
}

/* ---------------- viewport + sketching ---------------- */

interface Pending { tool: SketchTool; pts: { id?: string; x: number; y: number; origin?: boolean }[] }

function Viewport({ part, sketchId }: { part: PartDoc; sketchId: string | null }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<CadView | null>(null);
  const [tick, setTick] = useState(0);
  const build = useCad((s) => s.build);
  const modelSel = useCad((s) => s.modelSel);
  const sketchSel = useCad((s) => s.sketchSel);
  const draft = useCad((s) => s.draft);
  const tool = useCad((s) => s.tool);
  const fitNonce = useCad((s) => s.fitNonce);
  const viewReq = useCad((s) => s.view);
  const dimEdit = useCad((s) => s.dimEdit);
  const hover = useCad((s) => s.hover);
  const sk = sketchOf(part, sketchId);
  const plane = useMemo(() => (sk ? resolvePlane(sk.plane) : null), [sk]);
  const pending = useRef<Pending | null>(null);
  const drag = useRef<{ id: string; moved: boolean } | null>(null);
  const [hoverModel, setHoverModel] = useState<ModelPick | null>(null);
  const [status, setStatus] = useState<{ dof: number; ok: boolean; conflicts: string[]; free: Set<string> }>({ dof: 0, ok: true, conflicts: [], free: new Set() });

  useEffect(() => {
    const v = new CadView(host.current!); view.current = v;
    v.onChange = () => setTick((t) => t + 1);
    (window as unknown as { __cadView?: CadView; __cadState?: typeof useCad.getState }).__cadView = v;
    (window as unknown as { __cadState?: typeof useCad.getState }).__cadState = useCad.getState;
    setTimeout(() => v.fit(), 0);
    return () => { v.dispose(); view.current = null; };
  }, []);

  // Bodies (ghosted while sketching).
  useEffect(() => { view.current?.setBuild(build, part.color, !!sk); }, [build, part.color, sk]);
  const firstBuild = useRef(true);
  useEffect(() => { if (build?.bodies.length && firstBuild.current) { firstBuild.current = false; view.current?.fit(); } }, [build]);
  useEffect(() => { if (fitNonce) view.current?.fit(); }, [fitNonce]);
  useEffect(() => {
    if (!viewReq || !view.current) return;
    if (viewReq.dir === "normal") { if (plane) view.current.setView("top", plane); }
    else view.current.setView(viewReq.dir);
  }, [viewReq]); // eslint-disable-line react-hooks/exhaustive-deps

  // Model selection highlight (part mode and feature dialogs).
  const draftPicks = useMemo<ModelPick[]>(() => {
    if (!draft || !build) return [];
    const f = draft.feature;
    // Show draft edge/face refs by matching them to the current mesh.
    if (f.type === "fillet" || f.type === "chamfer") return f.edges.map((r) => nearestEdge(build, r.p)).filter((x): x is ModelPick => !!x);
    if (f.type === "shell") return f.faces.map((r) => nearestFace(build, r.p, r.n)).filter((x): x is ModelPick => !!x);
    return [];
  }, [draft, build]);
  useEffect(() => { view.current?.setSelection(sk ? [] : draft ? draftPicks : modelSel, sk ? null : hoverModel); }, [modelSel, draftPicks, hoverModel, sk, draft, build]);

  // Sketch solve status (DOF, free entities) for colouring.
  useEffect(() => {
    if (!sk) return;
    const { result } = resolve({ points: sk.points, curves: sk.curves, constraints: sk.constraints });
    setStatus({ dof: result.dof, ok: result.ok, conflicts: result.conflicts, free: result.free });
  }, [sk]);
  useEffect(() => {
    // Default planes clutter the view once there's a solid (Onshape hides them too); sketch planes still pick from the list.
    view.current?.setPlanesVisible(!sk && !(build?.bodies.length));
    view.current?.setSketch(plane, sk, sk ? { free: status.free, conflicts: new Set(status.conflicts), selected: new Set(sketchSel), hover } : undefined);
  }, [sk, plane, status, sketchSel, hover, tick, build]);
  useEffect(() => { if (pending.current && pending.current.tool !== cad().tool) pending.current = null; view.current?.setPreview(null, []); }, [tool, sketchId]);

  const snapAt = useCallback((cx: number, cy: number): Pending["pts"][number] | null => {
    const v = view.current; if (!v || !plane || !sk) return null;
    const hit = v.planeHit(cx, cy, plane); if (!hit) return null;
    const pick = v.pickSketch(cx, cy);
    if (pick?.kind === "point") { const p = sk.points.find((q) => q.id === pick.id)!; return { id: p.id, x: p.x, y: p.y }; }
    const o = v.toScreen(planeToWorld(plane, 0, 0));
    if (Math.hypot(o[0] - cx, o[1] - cy) < 8) return { x: 0, y: 0, origin: true };
    return { x: hit[0], y: hit[1] };
  }, [plane, sk]);

  /** Get (or create) the point for a snapped location inside an edit. */
  const placePoint = (g: SketchGeom, s: Pending["pts"][number]): { g: SketchGeom; id: string } => {
    if (s.id && g.points.some((p) => p.id === s.id)) return { g, id: s.id };
    if (s.origin) { const r = originPoint(g, sk!.id); return { g: r.sk, id: r.id }; }
    const r = addPoint(g, s.x, s.y); return { g: r.sk, id: r.id };
  };

  const addLine = (g: SketchGeom, a: string, b: string, construction: boolean): SketchGeom => {
    const id = uid("l");
    g = { ...g, curves: [...g.curves, { id, type: "line", a, b, ...(construction ? { construction } : {}) }] };
    const A = g.points.find((p) => p.id === a)!, B = g.points.find((p) => p.id === b)!;
    const dx = B.x - A.x, dy = B.y - A.y; const tol = Math.tan((3 * Math.PI) / 180);
    if (Math.abs(dy) <= tol * Math.abs(dx)) g = addConstraint(g, { type: "horizontal", line: id });
    else if (Math.abs(dx) <= tol * Math.abs(dy)) g = addConstraint(g, { type: "vertical", line: id });
    return g;
  };

  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const v = view.current; if (!v) return;
    try { (e.target as HTMLElement).setPointerCapture?.(e.pointerId); } catch { /* synthetic events */ }
    if (!sk) { modelClick(e); return; }
    const t = cad().tool; const constr = cad().construction;
    if (t === "select" || t === "dimension") {
      const pick = v.pickSketch(e.clientX, e.clientY);
      if (t === "dimension") { dimensionClick(pick?.id ?? null, e.clientX, e.clientY); return; }
      if (!pick) { cad().set({ sketchSel: [] }); return; }
      const sel = cad().sketchSel;
      cad().set({ sketchSel: e.shiftKey || e.ctrlKey || e.metaKey ? (sel.includes(pick.id) ? sel.filter((x) => x !== pick.id) : [...sel, pick.id]) : (sel.includes(pick.id) ? sel : [pick.id]) });
      if (pick.kind === "point" && !pick.id.endsWith(":origin")) { drag.current = { id: pick.id, moved: false }; ed().beginGesture(); }
      return;
    }
    const s = snapAt(e.clientX, e.clientY); if (!s) return;
    if (pending.current && pending.current.tool !== t) pending.current = null;
    const pend = pending.current;
    if (t === "point") {
      if (s.id) return; // already a point there
      editSketch("Add point", (g) => {
        // A point on the origin is a real (hole-centre) point tied to the origin, not the construction origin itself.
        if (s.origin) { const o = originPoint(g, sk.id); const r = addPoint(o.sk, 0, 0); return addConstraint(r.sk, { type: "coincident", a: r.id, b: o.id }); }
        return addPoint(g, s.x, s.y).sk;
      });
      return;
    }
    if (!pend) { pending.current = { tool: t, pts: [s] }; return; }
    if (t === "line") {
      const start = pend.pts[0]!;
      if (start.id && start.id === s.id) return;
      let endId = "";
      editSketch("Add line", (g) => { const a = placePoint(g, start); const b = placePoint(a.g, s); endId = b.id; return addLine(b.g, a.id, b.id, constr); });
      // Chain from the new end unless we closed onto an existing point.
      pending.current = s.id ? null : { tool: t, pts: [{ id: endId, x: s.x, y: s.y }] };
      if (!pending.current) v.setPreview(null, []);
      return;
    }
    if (t === "rect") {
      const a0 = pend.pts[0]!;
      editSketch("Add rectangle", (g) => {
        const A = placePoint(g, a0); const C = placePoint(A.g, s); g = C.g;
        const pa = g.points.find((p) => p.id === A.id)!, pc = g.points.find((p) => p.id === C.id)!;
        const B = addPoint(g, pc.x, pa.y, constr); const D = addPoint(B.sk, pa.x, pc.y, constr); g = D.sk;
        const ids = [A.id, B.id, C.id, D.id]; const lines = ids.map(() => uid("l"));
        g = { ...g, curves: [...g.curves, ...lines.map((id, i) => ({ id, type: "line" as const, a: ids[i]!, b: ids[(i + 1) % 4]!, ...(constr ? { construction: true } : {}) }))] };
        g = addConstraint(g, { type: "horizontal", line: lines[0]! }); g = addConstraint(g, { type: "horizontal", line: lines[2]! });
        g = addConstraint(g, { type: "vertical", line: lines[1]! }); g = addConstraint(g, { type: "vertical", line: lines[3]! });
        return g;
      });
      pending.current = null; v.setPreview(null, []); return;
    }
    if (t === "circle") {
      const c0 = pend.pts[0]!; const r = Math.hypot(s.x - c0.x, s.y - c0.y); if (r < 1e-6) return;
      editSketch("Add circle", (g) => { const C = placePoint(g, c0); return { ...C.g, curves: [...C.g.curves, { id: uid("c"), type: "circle", c: C.id, r, ...(constr ? { construction: true } : {}) }] }; });
      pending.current = null; v.setPreview(null, []); return;
    }
    if (t === "arc") {
      if (pend.pts.length < 2) { pend.pts.push(s); return; }
      const [c0, a0] = pend.pts as [Pending["pts"][number], Pending["pts"][number]];
      const r = Math.hypot(a0.x - c0.x, a0.y - c0.y); const ang = Math.atan2(s.y - c0.y, s.x - c0.x);
      const end = s.id ? s : { x: c0.x + r * Math.cos(ang), y: c0.y + r * Math.sin(ang) };
      // Counter-clockwise from start to end unless the cursor went the other way (then swap).
      const crossZ = (a0.x - c0.x) * (end.y - c0.y) - (a0.y - c0.y) * (end.x - c0.x);
      editSketch("Add arc", (g) => {
        const C = placePoint(g, c0); const A = placePoint(C.g, a0); const B = placePoint(A.g, end);
        const [a, b] = crossZ >= 0 ? [A.id, B.id] : [B.id, A.id];
        return { ...B.g, curves: [...B.g.curves, { id: uid("a"), type: "arc", c: C.id, a, b, ...(constr ? { construction: true } : {}) }] };
      });
      pending.current = null; v.setPreview(null, []); return;
    }
  };

  const onMove = (e: React.PointerEvent) => {
    const v = view.current; if (!v) return;
    if (!sk) {
      if (e.buttons) return;
      const want = draft ? (draft.feature.type === "shell" ? "face" : draft.feature.type === "fillet" || draft.feature.type === "chamfer" ? "edge" : null) : "any";
      if (!want) { if (hoverModel) setHoverModel(null); return; }
      const p = v.pickModel(e.clientX, e.clientY, want);
      const next = p && p.kind !== "plane" ? p : null;
      if (next?.index !== hoverModel?.index || next?.kind !== hoverModel?.kind || next?.body !== hoverModel?.body) setHoverModel(next);
      return;
    }
    if (drag.current && plane) {
      const hit = v.planeHit(e.clientX, e.clientY, plane); if (!hit) return;
      drag.current.moved = true;
      const cur = sketchOf(activePart(), sk.id)!;
      const { geom } = resolve({ points: cur.points, curves: cur.curves, constraints: cur.constraints }, { id: drag.current.id, x: hit[0], y: hit[1] });
      ed().applyTransient((d) => { const p = d.parts?.find((x) => x.id === part.id); const f = p?.features.find((x) => x.id === sk.id); if (f?.type === "sketch") { f.points = geom.points; f.curves = geom.curves; } });
      return;
    }
    const pick = v.pickSketch(e.clientX, e.clientY);
    if ((pick?.id ?? null) !== cad().hover) cad().set({ hover: pick?.id ?? null });
    const pend = pending.current; if (!pend || !plane) return;
    const s = snapAt(e.clientX, e.clientY); if (!s) return;
    const a = pend.pts[0]!;
    const lines: [number, number][][] = [];
    if (pend.tool === "line") lines.push([[a.x, a.y], [s.x, s.y]]);
    if (pend.tool === "rect") lines.push([[a.x, a.y], [s.x, a.y], [s.x, s.y], [a.x, s.y], [a.x, a.y]]);
    if (pend.tool === "circle") { const r = Math.hypot(s.x - a.x, s.y - a.y); lines.push(curvePolyline({ id: "", type: "circle", c: "c", r }, new Map([["c", a]]))); }
    if (pend.tool === "arc") {
      if (pend.pts.length === 1) lines.push([[a.x, a.y], [s.x, s.y]]);
      else { const st = pend.pts[1]!; const r = Math.hypot(st.x - a.x, st.y - a.y); const ang = Math.atan2(s.y - a.y, s.x - a.x); const en = { x: a.x + r * Math.cos(ang), y: a.y + r * Math.sin(ang) };
        const cz = (st.x - a.x) * (en.y - a.y) - (st.y - a.y) * (en.x - a.x);
        lines.push(curvePolyline({ id: "", type: "arc", c: "c", a: cz >= 0 ? "a" : "b", b: cz >= 0 ? "b" : "a" }, new Map([["c", a], ["a", st], ["b", en]]))); }
    }
    v.setPreview(plane, lines);
  };

  const onUp = () => {
    if (drag.current) { const moved = drag.current.moved; drag.current = null; if (moved) ed().commitGesture("Drag sketch point"); else ed().cancelGesture(); }
  };

  const onDouble = () => { if (sk && pending.current?.tool === "line") { pending.current = null; view.current?.setPreview(null, []); } };

  function modelClick(e: React.PointerEvent) {
    const v = view.current!; const d = cad().draft;
    if (d) {
      const f = d.feature;
      if (f.type === "fillet" || f.type === "chamfer") {
        const p = v.pickModel(e.clientX, e.clientY, "edge"); if (!p || p.kind !== "edge") return;
        const near = f.edges.findIndex((r) => Math.hypot(r.p[0] - p.p[0], r.p[1] - p.p[1], r.p[2] - p.p[2]) < 1e-6);
        const edges = near >= 0 ? f.edges.filter((_, i) => i !== near) : [...f.edges, { p: p.p }];
        cad().set({ draft: { ...d, feature: { ...f, edges } } });
      } else if (f.type === "shell") {
        const p = v.pickModel(e.clientX, e.clientY, "face"); if (!p || p.kind !== "face") return;
        const has = f.faces.findIndex((r) => nearestFace(cad().build!, r.p, r.n)?.index === p.index);
        const faces = has >= 0 ? f.faces.filter((_, i) => i !== has) : [...f.faces, faceRef(p)];
        cad().set({ draft: { ...d, feature: { ...f, faces } } });
      }
      return;
    }
    const p = v.pickModel(e.clientX, e.clientY);
    if (!p) { cad().set({ modelSel: [] }); return; }
    if (p.kind === "plane") { cad().set({ modelSel: [] }); return; }
    const sel = cad().modelSel; const same = (m: ModelPick) => m.kind === p.kind && m.body === p.body && m.index === p.index;
    cad().set({ modelSel: e.shiftKey || e.ctrlKey || e.metaKey ? (sel.some(same) ? sel.filter((m) => !same(m)) : [...sel, p]) : [p] });
  }

  const dimSel = useRef<string[]>([]);
  function dimensionClick(id: string | null, cx: number, cy: number) {
    if (!id) { dimSel.current = []; cad().set({ sketchSel: [] }); return; }
    const cur = sketchOf(activePart(), sketchId)!;
    dimSel.current = [...dimSel.current.filter((x) => x !== id), id];
    const isCurve = cur.curves.some((c) => c.id === id);
    // A single line/circle/arc dimensions right away; points wait for a second pick.
    const selNow = dimSel.current.length === 1 && isCurve ? dimSel.current : dimSel.current.length >= 2 ? dimSel.current.slice(-2) : null;
    cad().set({ sketchSel: dimSel.current });
    if (!selNow) return;
    const spec = dimensionFor(cur, selNow); if (!spec) { dimSel.current = [id]; return; }
    createDimension(cur, spec, cx, cy);
    dimSel.current = [];
  }

  // Dimension labels.
  const labels = useMemo(() => {
    const v = view.current; if (!v || !sk || !plane) return [];
    const P = new Map(sk.points.map((p) => [p.id, p]));
    return sk.constraints.filter((c): c is Extract<SketchConstraint, { value: number }> => "value" in c).map((c) => {
      const at = dimAnchor(sk, c, P); const s = v.toLocal(planeToWorld(plane, at[0], at[1]));
      const text = c.type === "angle" ? fmtAngle(c.value) : c.type === "diameter" ? `Ø${fmtLen(c.value, part.units).replace(/ (mm|in)$/, "")}` : c.type === "radius" ? `R${fmtLen(c.value, part.units).replace(/ (mm|in)$/, "")}` : fmtLen(c.value, part.units).replace(/ (mm|in)$/, "");
      return { id: c.id, x: s[0], y: s[1], text, conflict: status.conflicts.includes(c.id) };
    });
  }, [sk, plane, tick, part.units, status]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="cad-viewport" ref={host} data-testid="cad-viewport"
      onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onDoubleClick={onDouble}
      onContextMenu={(e) => e.preventDefault()}>
      {labels.map((l) => (
        <div key={l.id} className={`cad-dim ${sketchSel.includes(l.id) ? "sel" : ""} ${l.conflict ? "conflict" : ""}`} style={{ left: l.x, top: l.y }}
          onPointerDown={(e) => { e.stopPropagation(); cad().set({ sketchSel: [l.id] }); }}
          onDoubleClick={(e) => { e.stopPropagation(); const r = host.current!.getBoundingClientRect(); cad().set({ dimEdit: { constraintId: l.id, x: e.clientX - r.left, y: e.clientY - r.top } }); }}>{l.text}</div>
      ))}
      {dimEdit && sk && <DimEditor part={part} sk={sk} />}
      {sk && (
        <div className={`cad-status ${status.ok ? "" : "bad"}`} data-testid="cad-sketch-status">
          {!status.ok ? `Over-constrained: ${status.conflicts.length} conflicting` : status.dof === 0 ? "Fully defined" : `${status.dof} degree${status.dof === 1 ? "" : "s"} of freedom`}
          {" · "}{TOOL_HINTS[tool]}
        </div>
      )}
      {!sk && !draft && <div className="cad-status subtle">Right-drag to orbit · middle-drag to pan · wheel to zoom · click faces and edges to select</div>}
    </div>
  );
}

const TOOL_HINTS: Record<SketchTool, string> = {
  select: "Click to select, drag points, Delete removes",
  line: "Click points; Esc or double-click ends the chain",
  rect: "Click two opposite corners",
  circle: "Click the centre, then a point on the circle",
  arc: "Click the centre, the start, then the end",
  point: "Click to place points (hole centres)",
  dimension: "Click a line, circle or arc, or two points; type the value",
};

function createDimension(sk: CadSketchFeature, spec: NonNullable<ReturnType<typeof dimensionFor>>, cx: number, cy: number) {
  const value = measure(sk, spec);
  const id = uid("k");
  editSketch("Add dimension", (g) => addConstraint(g, { ...spec, value, id } as never));
  const hostEl = document.querySelector("[data-testid=cad-viewport]")!.getBoundingClientRect();
  cad().set({ dimEdit: { constraintId: id, x: cx - hostEl.left, y: cy - hostEl.top }, sketchSel: [] });
}

function DimEditor({ part, sk }: { part: PartDoc; sk: CadSketchFeature }) {
  const ed0 = useCad((s) => s.dimEdit)!;
  const c = sk.constraints.find((x) => x.id === ed0.constraintId) as Extract<SketchConstraint, { value: number }> | undefined;
  const [text, setText] = useState(() => (c ? (c.type === "angle" ? fmtAngle(c.value) : fmtLen(c.value, part.units)) : ""));
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.select(); }, []);
  if (!c) return null;
  const commit = () => {
    const v = c.type === "angle" ? parseAngle(text.replace("°", "")) : parseLength(text, part.units);
    if (v === null || !(v > 0 || (c.type === "distance" && v >= 0))) { ref.current?.classList.add("bad"); return; }
    editSketch("Set dimension", (g) => ({ ...g, constraints: g.constraints.map((x) => x.id === c.id ? { ...x, value: v } as SketchConstraint : x) }));
    cad().set({ dimEdit: null });
  };
  return (
    <input ref={ref} className="cad-dim-edit" data-testid="cad-dim-edit" style={{ left: ed0.x, top: ed0.y }} value={text} onChange={(e) => setText(e.target.value)}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") commit(); if (e.key === "Escape") cad().set({ dimEdit: null }); }} onBlur={commit} />
  );
}

/** Where a dimension's label sits (sketch coords). */
function dimAnchor(sk: CadSketchFeature, c: Extract<SketchConstraint, { value: number }>, P: Map<string, { x: number; y: number }>): [number, number] {
  if (c.label) return [c.label.x, c.label.y];
  const curve = (id: string) => sk.curves.find((x) => x.id === id);
  const mid = (a: { x: number; y: number }, b: { x: number; y: number }): [number, number] => [(a.x + b.x) / 2, (a.y + b.y) / 2];
  const offsetLine = (a: { x: number; y: number }, b: { x: number; y: number }): [number, number] => {
    const m = mid(a, b); const dx = b.x - a.x, dy = b.y - a.y; const l = Math.hypot(dx, dy) || 1; const k = Math.max(2, l * 0.08);
    return [m[0] - (dy / l) * k, m[1] + (dx / l) * k];
  };
  if (c.type === "radius" || c.type === "diameter") {
    const cu = curve(c.curve); if (!cu || cu.type === "line") return [0, 0]; const o = P.get(cu.c)!;
    const r = cu.type === "circle" ? cu.r : Math.hypot(P.get(cu.a)!.x - o.x, P.get(cu.a)!.y - o.y);
    return [o.x + r * 0.71, o.y + r * 0.71];
  }
  if (c.type === "angle") {
    const a = curve(c.a), b = curve(c.b);
    if (a?.type === "line" && b?.type === "line") { const m1 = mid(P.get(a.a)!, P.get(a.b)!), m2 = mid(P.get(b.a)!, P.get(b.b)!); return [(m1[0] + m2[0]) / 2, (m1[1] + m2[1]) / 2]; }
    return [0, 0];
  }
  if (c.type === "radius" as string || c.type === "diameter" as string) return [0, 0];
  const cc = c as Extract<SketchConstraint, { a: string; value: number }>;
  const a = curve(cc.a);
  if (a?.type === "line" && !("b" in cc && cc.b)) return offsetLine(P.get(a.a)!, P.get(a.b)!);
  const pa = P.get(cc.a); const b = "b" in cc && cc.b ? (P.get(cc.b) ?? (() => { const l = curve(cc.b!); return l?.type === "line" ? { x: (P.get(l.a)!.x + P.get(l.b)!.x) / 2, y: (P.get(l.a)!.y + P.get(l.b)!.y) / 2 } : undefined; })()) : undefined;
  if (pa && b) return offsetLine(pa, b);
  return [0, 0];
}

function nearestEdge(build: NonNullable<ReturnType<typeof cad>["build"]>, p: Vec3): ModelPick | null {
  let best: { d: number; m: ModelPick } | null = null;
  for (const b of build.bodies) for (const e of b.edges) {
    // Distance from p to the edge polyline.
    for (let i = e.start; i < e.start + e.count; i += 2) {
      const a: Vec3 = [b.edgeLines[i * 3]!, b.edgeLines[i * 3 + 1]!, b.edgeLines[i * 3 + 2]!], c: Vec3 = [b.edgeLines[i * 3 + 3]!, b.edgeLines[i * 3 + 4]!, b.edgeLines[i * 3 + 5]!];
      const d = segDist3(p, a, c);
      if (!best || d < best.d) best = { d, m: { kind: "edge", body: b.id, index: e.index, p: e.mid } };
    }
  }
  return best && best.d < 0.05 ? best.m : null;
}
function nearestFace(build: NonNullable<ReturnType<typeof cad>["build"]>, p: Vec3, n: Vec3): ModelPick | null {
  let best: { d: number; m: ModelPick } | null = null;
  for (const b of build.bodies) for (const f of b.faces) {
    if (f.normal[0] * n[0] + f.normal[1] * n[1] + f.normal[2] * n[2] < 0.99) continue;
    if (f.plane) { const d = Math.abs((p[0] - f.center[0]) * f.normal[0] + (p[1] - f.center[1]) * f.normal[1] + (p[2] - f.center[2]) * f.normal[2]); if (!best || d < best.d) best = { d, m: { kind: "face", body: b.id, index: f.index, p: f.center, n: f.normal, plane: f.plane } }; }
  }
  return best && best.d < 1e-3 ? best.m : null;
}
function segDist3(p: Vec3, a: Vec3, b: Vec3): number {
  const ab: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]; const l = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2;
  const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1] + (p[2] - a[2]) * ab[2]) / l)) : 0;
  return Math.hypot(p[0] - (a[0] + t * ab[0]), p[1] - (a[1] + t * ab[1]), p[2] - (a[2] + t * ab[2]));
}

/* ---------------- keys ---------------- */

function useCadKeys() {
  useEffect(() => pushKeyHandler((combo) => {
    if (ed().workspace !== "cad") return false;
    const s = cad(); const part = activePart();
    if (s.dimEdit) return false;
    if (s.sketchId) {
      const sk = sketchOf(part, s.sketchId); if (!sk) return false;
      const tools: Record<string, SketchTool> = { l: "line", r: "rect", c: "circle", a: "arc", p: "point", d: "dimension" };
      if (combo === "escape") { if (s.tool !== "select") s.set({ tool: "select" }); else s.set({ sketchSel: [] }); return true; }
      if (combo === "enter") { finishSketch(); return true; }
      if (combo === "delete" || combo === "backspace") { if (s.sketchSel.length) { editSketch("Delete", (g) => deleteEntities(g, new Set(s.sketchSel))); s.set({ sketchSel: [] }); } return true; }
      if (combo === "q") { if (s.sketchSel.length) editSketch("Toggle construction", (g) => ({ ...g, curves: g.curves.map((c) => s.sketchSel.includes(c.id) ? { ...c, construction: !c.construction } : c) })); else s.set({ construction: !s.construction }); return true; }
      if (combo === "d" && s.sketchSel.length) {
        const spec = dimensionFor(sk, s.sketchSel);
        if (spec) { const r = document.querySelector("[data-testid=cad-viewport]")!.getBoundingClientRect(); createDimension(sk, spec, r.left + r.width / 2, r.top + r.height / 2); return true; }
      }
      if (tools[combo] && !(combo === "c" && false)) { s.set({ tool: tools[combo]!, sketchSel: [] }); return true; }
      const cmap: Record<string, string> = { h: "horizontal", v: "vertical", i: "coincident", e: "equal", t: "tangent", b: "parallel", m: "midpoint", f: "fixed" };
      const want = cmap[combo];
      if (want && s.sketchSel.length) {
        const opts = applicableConstraints(sk, s.sketchSel); const o = opts.find((x) => x.type === want || (want === "coincident" && x.type === "pointOnCurve"));
        if (o) editSketch(o.label, (g) => applyToSelection(g, s.sketchSel, o.type));
        return true;
      }
      if (combo === "n") { s.set({ view: { nonce: Date.now(), dir: "normal" } }); return true; }
      if (combo === "f") { s.set({ fitNonce: Date.now() }); return true; }
      if (combo === "ctrl+z" || combo === "ctrl+shift+z" || combo === "ctrl+y") return false;
      return /^[a-z]$/.test(combo); // swallow other letters so timeline tools don't fire
    }
    const feat: Record<string, Exclude<CadFeature["type"], "sketch">> = { "shift+e": "extrude", "shift+w": "revolve", "shift+f": "fillet", "shift+c": "chamfer", "shift+l": "shell", "shift+h": "hole", "shift+p": "pattern" };
    if (feat[combo]) { openFeature(feat[combo]!); return true; }
    if (combo === "shift+s") { sketchOnSelection(s.modelSel.find((m) => m.kind === "face" && m.plane)); return true; }
    if (combo === "escape") { if (s.draft) s.set({ draft: null }); else s.set({ modelSel: [] }); return true; }
    if (combo === "enter" && s.draft) { commitDraft(); return true; }
    if (combo === "f") { s.set({ fitNonce: Date.now() }); return true; }
    if (combo === "shift+7") { s.set({ view: { nonce: Date.now(), dir: "iso" } }); return true; }
    if (/^[a-z]$/.test(combo)) return true;
    return false;
  }), []);
}

export const _test = { editSketch, startSketch, finishSketch, openFeature, commitDraft, exportActive, newPartStudio };
void cross; void (null as unknown as CadPlane);
