import { useEffect, useState } from "react";
import { openProjectCmd, openProjectPath, importCmd } from "../commands";
import { useEditor } from "../state/store";
import { newProject, newSequence, defaultSequenceSettings } from "../model/factory";
import { Icon } from "../ui/icons";
import monogram from "../assets/monogram-tile.png";

const STARTERS = [
  { label: "4K · 120 fps", w: 3840, h: 2160, fps: { num: 120, den: 1 } },
  { label: "4K · 60 fps", w: 3840, h: 2160, fps: { num: 60, den: 1 } },
  { label: "4K · 24 fps (cinema)", w: 3840, h: 2160, fps: { num: 24, den: 1 } },
  { label: "1080p · 60 fps", w: 1920, h: 1080, fps: { num: 60, den: 1 } },
  { label: "Vertical 1080×1920 · 30 fps", w: 1080, h: 1920, fps: { num: 30, den: 1 } },
];

export function Welcome({ onClose }: { onClose: () => void }) {
  const [recent, setRecent] = useState<{ path: string; name: string; openedAt: string }[]>([]);
  const [starter, setStarter] = useState(0);
  const [recoverable, setRecoverable] = useState<{ path: string; projectId: string; name: string; at: string }[]>([]);
  useEffect(() => { void window.apex.getRecentProjects().then(setRecent).catch(() => setRecent([])); }, []);
  useEffect(() => {
    void (async () => {
      const list = await window.apex.listAutosaves().catch(() => []);
      const out: typeof recoverable = [];
      for (const a of list.slice(0, 8)) {
        try {
          const p = JSON.parse(await window.apex.readTextFile(a.path)) as { name?: string };
          out.push({ path: a.path, projectId: a.projectId, name: p.name ?? "Untitled Project", at: new Date(a.mtimeMs).toLocaleString() });
        } catch { /* unreadable autosave: skip */ }
      }
      setRecoverable(out);
    })();
  }, []);

  const start = () => {
    const s = STARTERS[starter]!;
    const p = newProject();
    const seq = newSequence("Sequence 1", { ...defaultSequenceSettings(), width: s.w, height: s.h, fps: s.fps });
    useEditor.getState().loadProject({ ...p, sequences: [seq], activeSequenceId: seq.id }, null);
    onClose();
  };

  return (
    <div className="welcome">
      <div className="welcome-card">
        <div>
          <div className="brand" style={{ fontSize: 14, marginBottom: 18 }}><img className="brand-mark" src={monogram} alt="" style={{ width: 40, height: 40 }} /> Apex Edit</div>
          <h1>Start editing</h1>
          <div className="sub">4K up to 120 fps, GPU-accelerated, with a built-in 3D animation layer.</div>
          <div className="actions">
            <div className="form-row">
              <select className="input" style={{ flex: 1, height: 38 }} value={starter} onChange={(e) => setStarter(Number(e.target.value))}>
                {STARTERS.map((s, i) => <option key={s.label} value={i}>{s.label}</option>)}
              </select>
              <button className="btn primary" style={{ height: 38 }} onClick={start}>New project</button>
            </div>
            <button className="btn" onClick={() => { void openProjectCmd().then(() => { if (useEditor.getState().projectPath) onClose(); }); }}><Icon name="folder" /> Open project…</button>
            <button className="btn" onClick={() => { start(); void importCmd(false); }}><Icon name="import" /> New project and import media…</button>
            <button className="btn ghost" onClick={onClose}>Skip</button>
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {recoverable.length > 0 && (
          <div className="recent recover">
            <div className="muted" style={{ padding: "4px 10px 8px", textTransform: "uppercase", fontSize: 10.5, letterSpacing: "0.08em", color: "var(--warn)" }}>Recover unsaved work</div>
            {recoverable.map((r) => (
              <div key={r.path} className="recent-item" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <div style={{ flex: 1, minWidth: 0 }} onClick={() => { void openProjectPath(r.path, { recovered: true }).then(onClose); }}>
                  <div>{r.name}</div>
                  <div className="p">Autosaved {r.at} — click to restore, then Save</div>
                </div>
                <button className="btn ghost" title="Discard this autosave" onClick={() => { void window.apex.removeAutosave(r.projectId).then(() => setRecoverable((l) => l.filter((x) => x.path !== r.path))); }}>Discard</button>
              </div>
            ))}
          </div>
        )}
        <div className="recent">
          <div className="muted" style={{ padding: "4px 10px 8px", textTransform: "uppercase", fontSize: 10.5, letterSpacing: "0.08em" }}>Recent projects</div>
          {recent.length === 0 && <div className="muted" style={{ padding: 10 }}>Nothing yet. Projects you save show up here.</div>}
          {recent.map((r) => (
            <div key={r.path} className="recent-item" onClick={() => { void openProjectPath(r.path).then(onClose); }}>
              <div>{r.name}</div>
              <div className="p">{r.path}</div>
            </div>
          ))}
        </div>
        </div>
      </div>
    </div>
  );
}
