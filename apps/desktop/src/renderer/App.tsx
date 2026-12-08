import { useEffect, useState, type ReactNode } from "react";
import type { JobStatus } from "@apex/contract";
import { useEditor, activeSequence } from "./state/store";
import { engine } from "./engine";
import { run, autosave, saveProjectCmd, openProjectPath } from "./commands";
import { installShortcuts } from "./shortcuts";
import { Split, ContextMenuHost, Toasts } from "./ui/common";
import { Slot, SectionContents, Popouts, MinimizedStrip, openSection } from "./ui/sections";
import { useLayout, applyLook, sectionTitle, type SectionId } from "./state/layout";
import { CustomizeDialog } from "./panels/CustomizeDialog";
import { Icon } from "./ui/icons";
import { LeftPanel } from "./panels/LeftPanel";
import { MediaBin } from "./panels/MediaBin";
import { Monitor } from "./panels/Monitor";
import { RightPanel } from "./panels/RightPanel";
import { Timeline } from "./panels/timeline/Timeline";
import { AudioMeters } from "./panels/AudioMeters";
import { Scopes } from "./panels/Scopes";
import { SceneEditor } from "./panels/scene/SceneEditor";
import { PartStudio } from "./panels/cad/PartStudio";
import { Dialogs } from "./panels/Dialogs";
import { Welcome } from "./panels/Welcome";
import { Academy } from "./panels/Academy";
import monogram from "./assets/monogram-tile.png";

function TopBar() {
  const workspace = useEditor((s) => s.workspace);
  const name = useEditor((s) => s.project.name);
  const dirty = useEditor((s) => s.dirty);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const undoLabel = useEditor((s) => s.past[s.past.length - 1]?.label);
  const redoLabel = useEditor((s) => s.future[0]?.label);
  return (
    <div className="topbar">
      <div className="brand"><img className="brand-mark" src={monogram} alt="" /> Apex Edit</div>
      <div className="ws-tabs" role="tablist">
        <button className={`ws-tab ${workspace === "edit" ? "active" : ""}`} onClick={() => run("view.edit")} title="Ctrl+1">Edit</button>
        <button className={`ws-tab ${workspace === "color" ? "active" : ""}`} onClick={() => run("view.color")} title="Ctrl+2">Color</button>
        <button className={`ws-tab ${workspace === "scene" ? "active" : ""}`} onClick={() => run("view.scene")} title="Ctrl+3">3D</button>
        <button className={`ws-tab ${workspace === "cad" ? "active" : ""}`} data-testid="ws-cad" onClick={() => run("view.cad")} title="Ctrl+4">CAD</button>
      </div>
      <span className="spacer" />
      <span className="project-name">{name}{dirty && <span className="dirty" title="Unsaved changes">●</span>}</span>
      <span className="spacer" />
      <button className="icon-btn" disabled={!canUndo} title={undoLabel ? `Undo ${undoLabel} (Ctrl+Z)` : "Undo"} onClick={() => run("edit.undo")}><Icon name="undo" /></button>
      <button className="icon-btn" disabled={!canRedo} title={redoLabel ? `Redo ${redoLabel} (Ctrl+Shift+Z)` : "Redo"} onClick={() => run("edit.redo")}><Icon name="redo" /></button>
      <button className="btn ghost ask-btn" data-testid="academy-open" title="Apex Academy: hands-on lessons, basic to pro" onClick={() => run("help.academy")}>Learn</button>
      <button className="btn ghost ask-btn" data-testid="ask-open" title="Ask Apex: how to do something, or what's wrong (F1)" onClick={() => run("help.ask")}><Icon name="search" /> Ask</button>
      <button className="icon-btn" title="Keyboard shortcuts" onClick={() => run("edit.shortcuts")}><Icon name="settings" /></button>
      <button className="btn primary" onClick={() => run("file.export")}><Icon name="export" /> Export</button>
    </div>
  );
}

function StatusBar() {
  const playing = useEditor((s) => s.playing);
  const sel = useEditor((s) => s.selectedClips.length);
  const seq = useEditor(activeSequence);
  const path = useEditor((s) => s.projectPath);
  const [jobs, setJobs] = useState<Map<string, JobStatus>>(new Map());
  const [gpu, setGpu] = useState("");
  useEffect(() => {
    const t = setTimeout(() => { try { const c = engine.getCapabilities(); setGpu(`${c.gpuName} · ${c.renderBackend.toUpperCase()}`); } catch { /* engine not ready */ } }, 1500);
    const off = engine.on("job", (j) => setJobs((m) => {
      const n = new Map(m);
      if (j.state === "done" || j.state === "cancelled") n.delete(j.id); else n.set(j.id, j);
      if (j.state === "failed") useEditor.getState().toast("error", `${j.label} failed`, j.error);
      return n;
    }));
    return () => { clearTimeout(t); off(); };
  }, []);
  const running = [...jobs.values()].filter((j) => j.state === "running" || j.state === "queued");
  return (
    <div className="statusbar">
      <span className={playing ? "ok" : ""}>{playing ? "● Playing" : "Ready"}</span>
      <span>{seq.settings.width}×{seq.settings.height} @ {(seq.settings.fps.num / seq.settings.fps.den).toFixed(2).replace(/\.00$/, "")} fps</span>
      {sel > 0 && <span>{sel} clip{sel > 1 ? "s" : ""} selected</span>}
      {running.length > 0 && <span className="warn">{running[0]!.label} {Math.round(running[0]!.progress * 100)}%{running.length > 1 ? ` (+${running.length - 1} more)` : ""}</span>}
      <span className="spacer" />
      <span title={path ?? ""}>{path ? path.split(/[\\/]/).pop() : "Not saved yet"}</span>
      <span>{gpu}</span>
    </div>
  );
}

function EditLayout({ left }: { left: "media" | "scopes" }) {
  const sec = useLayout((s) => s.sections);
  const slot = (id: SectionId) => (sec[id].mode === "docked" ? <Slot id={id} /> : null);
  const top = (
    <Split dir="row" initial={310} min={200} persistKey="left-panel">
      {slot(left)}
      {sec.monitor.mode === "docked" || sec.inspector.mode === "docked" ? (
        <Split dir="row" initial={330} min={240} persistKey="inspector" second>
          {slot("monitor")}
          {slot("inspector")}
        </Split>
      ) : null}
    </Split>
  );
  const anyTop = sec[left].mode === "docked" || sec.monitor.mode === "docked" || sec.inspector.mode === "docked";
  return (
    <Split dir="col" initial={330} min={160} persistKey="tl-height" second>
      {anyTop ? top : null}
      {slot("timeline")}
    </Split>
  );
}

function SceneLayout() {
  const sec = useLayout((s) => s.sections);
  const slot = (id: SectionId) => (sec[id].mode === "docked" ? <Slot id={id} /> : null);
  const left = sec.sceneMedia.mode === "docked" || sec.scene.mode === "docked";
  return (
    <Split dir="row" initial={330} min={240} persistKey="scene-inspector" second>
      {left ? (
        <Split dir="row" initial={260} min={180} persistKey="scene-media">
          {slot("sceneMedia")}
          {slot("scene")}
        </Split>
      ) : null}
      {slot("inspector")}
    </Split>
  );
}

/** What each section shows. Rendered once; the section system moves it between slot, window and strip. */
const SECTION_RENDER: Record<SectionId, () => ReactNode> = {
  media: () => <LeftPanel />,
  scopes: () => <Scopes />,
  monitor: () => <Monitor />,
  inspector: () => <RightPanel />,
  timeline: () => <div style={{ display: "flex", flex: 1, minHeight: 0 }}><Timeline /><AudioMeters /></div>,
  sceneMedia: () => <MediaBin />,
  scene: () => <SceneEditor />,
  cad: () => <PartStudio />,
};

function EmptyWorkspace({ id }: { id: SectionId }) {
  const mode = useLayout((s) => s.sections[id].mode);
  return (
    <div className="empty-workspace">
      <div>{sectionTitle(id)} is {mode === "popped" ? "in its own window" : mode === "minimized" ? "minimized" : "closed"}.</div>
      <button className="btn" onClick={() => openSection(id)}>{mode === "popped" ? "Show its window" : "Open it here"}</button>
    </div>
  );
}

export function App() {
  const workspace = useEditor((s) => s.workspace);
  const layoutRev = useLayout((s) => s.rev);
  const cadMode = useLayout((s) => s.sections.cad.mode);
  const ui = useLayout((s) => s.ui);
  useEffect(() => applyLook(document, ui), [ui]);
  const [welcome, setWelcome] = useState(true);
  const dirty = useEditor((s) => s.dirty);
  const name = useEditor((s) => s.project.name);

  // Global wiring: shortcuts, native menu, file-open, close guard.
  useEffect(() => installShortcuts(), []);
  useEffect(() => window.apex.onMenuCommand((cmd) => run(cmd)), []);
  useEffect(() => window.apex.onOpenFile((p) => { setWelcome(false); void openProjectPath(p); }), []);
  useEffect(() => {
    window.apex.onCloseRequest(async () => {
      const st = useEditor.getState();
      if (!st.dirty) return true;
      const choice = await window.apex.askSaveChanges(st.project.name);
      if (choice === "save") return saveProjectCmd(false);
      if (choice === "discard") await window.apex.removeAutosave(st.project.id).catch(() => undefined);
      return choice === "discard";
    });
  }, []);
  useEffect(() => {
    window.apex.setTitle(`${dirty ? "● " : ""}${name} — Apex Edit`);
    window.apex.setDocumentEdited(dirty);
  }, [dirty, name]);

  // Autosave
  useEffect(() => {
    let id = 0;
    const arm = () => {
      clearInterval(id);
      const min = Number(localStorage.getItem("autosaveMinutes") ?? "2");
      if (min > 0) id = window.setInterval(() => void autosave(), min * 60_000);
    };
    arm();
    window.addEventListener("apex:prefs-changed", arm);
    return () => { clearInterval(id); window.removeEventListener("apex:prefs-changed", arm); };
  }, []);

  // Unhandled errors become toasts instead of silent failures.
  useEffect(() => {
    const onErr = (e: ErrorEvent) => useEditor.getState().toast("error", "Unexpected error", String(e.message));
    const onRej = (e: PromiseRejectionEvent) => useEditor.getState().toast("error", "Unexpected error", String((e.reason as Error)?.message ?? e.reason));
    window.addEventListener("error", onErr);
    window.addEventListener("unhandledrejection", onRej);
    return () => { window.removeEventListener("error", onErr); window.removeEventListener("unhandledrejection", onRej); };
  }, []);

  // Stop playback when leaving the timeline workspaces.
  useEffect(() => { if ((workspace === "scene" || workspace === "cad") && engine.getState() === "playing") engine.pause(); }, [workspace]);

  return (
    <div className="app" onDragOver={(e) => e.preventDefault()} onDrop={(e) => e.preventDefault()}>
      <TopBar />
      <div className="workspace" key={layoutRev}>
        {(workspace === "edit" || workspace === "color") && <EditLayout left={workspace === "color" ? "scopes" : "media"} />}
        {workspace === "cad" && (cadMode === "docked" ? <Slot id="cad" /> : <EmptyWorkspace id="cad" />)}
        {workspace === "scene" && <SceneLayout />}
      </div>
      <MinimizedStrip />
      <SectionContents render={SECTION_RENDER} />
      <Popouts />
      <CustomizeDialog />
      <StatusBar />
      <Dialogs />
      <Academy />
      <ContextMenuHost />
      <Toasts />
      {welcome && <Welcome onClose={() => setWelcome(false)} />}
    </div>
  );
}
