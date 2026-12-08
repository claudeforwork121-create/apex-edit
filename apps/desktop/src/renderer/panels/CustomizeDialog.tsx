/** View → Customize…: look of the app, the 3D viewer, where each section is, and saved layouts. */
import { useState } from "react";
import { Modal } from "../ui/common";
import { BUILTIN_LAYOUTS, DEFAULT_UI, DEFAULT_VIEWER, SECTIONS, useLayout, VIEWPORT_SECTIONS, type SectionMode, type Theme } from "../state/layout";
import { applyLayoutNamed, openSection } from "../ui/sections";
import { useEditor } from "../state/store";

const MODES: [SectionMode, string][] = [["docked", "Docked"], ["minimized", "Minimized"], ["popped", "Own window"], ["closed", "Closed"]];

export function CustomizeDialog() {
  const open = useLayout((s) => s.customizeOpen);
  const L = useLayout();
  const [name, setName] = useState("");
  if (!open) return null;
  const close = () => L.set({ customizeOpen: false });
  const row = (label: string, el: React.ReactNode, hint?: string) => (
    <label className="cust-row" title={hint}><span className="cust-label">{label}</span>{el}</label>
  );
  const range = (v: number, set: (n: number) => void, min: number, max: number, step: number, fmt: (n: number) => string, testid?: string) => (
    <span className="cust-range"><input type="range" min={min} max={max} step={step} value={v} data-testid={testid} onChange={(e) => set(Number(e.target.value))} /><span className="muted">{fmt(v)}</span></span>
  );
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  return (
    <Modal title="Customize" onClose={close} width={620} footer={<>
      <button className="btn" onClick={() => { L.set({ ui: DEFAULT_UI, viewer: DEFAULT_VIEWER }); }}>Reset look</button>
      <span className="spacer" />
      <button className="btn primary" onClick={close}>Done</button>
    </>}>
      <div className="cust" data-testid="customize">
        <h4>Look</h4>
        {row("Theme", <select className="input" data-testid="cust-theme" value={L.ui.theme} onChange={(e) => L.setUi({ theme: e.target.value as Theme })}>
          <option value="dark">Dark</option><option value="darker">Darker</option><option value="light">Light</option>
        </select>)}
        {row("Accent color", <input type="color" value={L.ui.accent} onChange={(e) => L.setUi({ accent: e.target.value })} />)}
        {row("UI size", range(L.ui.scale, (n) => L.setUi({ scale: n }), 0.9, 1.3, 0.05, pct, "cust-scale"))}
        {row("Spacing", <select className="input" value={L.ui.density} onChange={(e) => L.setUi({ density: e.target.value as "compact" | "roomy" })}>
          <option value="compact">Compact</option><option value="roomy">Roomy</option>
        </select>)}

        <h4>3D viewer</h4>
        {row("Background", <input type="color" value={L.viewer.background} onChange={(e) => L.setViewer({ background: e.target.value })} />, "Editor view only; renders use the scene's own background")}
        {row("Grid", <input type="checkbox" checked={L.viewer.grid} onChange={(e) => L.setViewer({ grid: e.target.checked })} />)}
        {row("Grid size", range(L.viewer.gridSize, (n) => L.setViewer({ gridSize: n }), 0.25, 4, 0.25, (n) => `${n}×`))}
        {row("Joint dots", range(L.viewer.jointSize, (n) => L.setViewer({ jointSize: n }), 0.5, 3, 0.1, pct))}
        {row("Gizmo size", range(L.viewer.gizmoSize, (n) => L.setViewer({ gizmoSize: n }), 0.5, 2.5, 0.1, pct))}
        {row("Bone hover color", <input type="color" value={L.viewer.hoverColor} onChange={(e) => L.setViewer({ hoverColor: e.target.value })} />)}
        {row("FPS readout", <input type="checkbox" checked={L.viewer.fps} onChange={(e) => L.setViewer({ fps: e.target.checked })} />)}

        <h4>Sections</h4>
        <div className="muted" style={{ fontSize: 11, marginBottom: 4 }}>Right-click any section's title bar for the same options. Minimized sections sit as tabs along the bottom.</div>
        {SECTIONS.map((s) => {
          const cur = L.sections[s.id].mode === "popped" && L.sections[s.id].clean ? "clean" : L.sections[s.id].mode;
          return row(`${s.title}`, <select className="input" data-testid={`cust-mode-${s.id}`} value={cur} onChange={(e) => {
            const m = e.target.value;
            if (m === "clean") { L.setClean(s.id, true); L.setMode(s.id, "popped"); return; }
            if (m === "popped") L.setClean(s.id, false);
            if (m === "docked") openSection(s.id); else L.setMode(s.id, m as SectionMode);
          }}>
            {MODES.map(([m, t]) => <option key={m} value={m}>{t}</option>)}
            {VIEWPORT_SECTIONS.includes(s.id) && <option value="clean">Own window, viewport only</option>}
          </select>, `Shown in: ${s.where}`);
        })}

        <h4>Layouts</h4>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginBottom: 6 }}>
          {BUILTIN_LAYOUTS.map((l) => <button key={l.name} className="btn" onClick={() => applyLayoutNamed(l.name)}>{l.name}</button>)}
          {L.saved.map((l) => (
            <span key={l.name} style={{ display: "inline-flex" }}>
              <button className="btn" onClick={() => applyLayoutNamed(l.name)}>{l.name}</button>
              <button className="btn" title={`Delete ${l.name}`} onClick={() => L.deleteLayout(l.name)}>×</button>
            </span>
          ))}
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          <input className="input" placeholder="Name this layout" value={name} data-testid="cust-layout-name" onChange={(e) => setName(e.target.value)} style={{ flex: 1 }} />
          <button className="btn" disabled={!name.trim()} onClick={() => { L.saveLayout(name.trim(), useEditor.getState().workspace); useEditor.getState().toast("success", "Layout saved", name.trim()); setName(""); }}>Save current layout</button>
        </div>
      </div>
    </Modal>
  );
}
