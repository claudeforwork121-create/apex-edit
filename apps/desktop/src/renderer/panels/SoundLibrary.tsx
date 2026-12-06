/**
 * Sound library: browse, search, preview and drop sound effects and music from
 * folders on disk. Subfolders become categories ("Sound Effects/Whooshes").
 * The default folder is Documents/Apex Edit/Sound Library; more folders can be added.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Flicks } from "@apex/contract";
import { secondsToFlicks } from "@apex/contract";
import { useEditor, activeSequence } from "../state/store";
import { engine } from "../engine";
import { addAssetToTimeline } from "../commands";
import { clipEnd } from "../model/edit";
import { Icon } from "../ui/icons";
import { showContextMenu } from "../ui/common";

export const FILE_PATHS_DRAG_TYPE = "application/x-apex-file-paths";

type Kind = "sfx" | "music";
interface Root { path: string; kind: Kind | "auto" }
interface Sound { path: string; name: string; title: string; category: string; kind: Kind; size: number; mtimeMs: number }

const DUR_KEY = "soundDurations.v1";
const loadDurations = (): Record<string, number> => { try { return JSON.parse(localStorage.getItem(DUR_KEY) ?? "{}") as Record<string, number>; } catch { return {}; } };
const saveDurations = (d: Record<string, number>) => { try { localStorage.setItem(DUR_KEY, JSON.stringify(d)); } catch { /* quota */ } };

const prettyTitle = (file: string) => file.replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();
const fmt = (s: number | undefined) => (s === undefined ? "–" : s < 60 ? `${s.toFixed(1)}s` : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`);

function classify(root: Root, relDir: string): { kind: Kind; category: string } {
  const parts = relDir.split("/").filter(Boolean);
  const top = (parts[0] ?? "").toLowerCase();
  let kind: Kind = root.kind === "auto" ? (/music|songs?|tracks?|score|bgm/.test(top) ? "music" : "sfx") : root.kind;
  // In the default library, "Sound Effects/..." and "Music/..." are the two sections; drop that level.
  if (root.kind === "auto" && (/^(sound effects?|sfx)$/.test(top) || /^music$/.test(top))) { parts.shift(); kind = /^music$/.test(top) ? "music" : "sfx"; }
  return { kind, category: parts.join(" / ") || (kind === "music" ? "Music" : "General") };
}

/** Insert a library sound at the playhead on the first audio track that's free for its length. */
async function placeSound(path: string) {
  const st = useEditor.getState();
  try {
    const asset = await engine.importFile(path);
    st.apply(`Import ${asset.name}`, (d) => { if (!d.media.some((m) => m.id === asset.id)) d.media.push(asset); });
    const seq = activeSequence(useEditor.getState());
    const t: Flicks = useEditor.getState().playhead;
    const end = t + (asset.duration || secondsToFlicks(5));
    let track = seq.audioTracks.findIndex((tr) => !tr.locked && !tr.clips.some((c) => c.start < end && clipEnd(c) > t));
    if (track < 0) track = seq.audioTracks.length; // addAssetToTimeline creates it
    addAssetToTimeline(asset, t, 0, track);
  } catch (err) {
    st.toast("error", `Couldn't add ${path.split(/[\\/]/).pop()}`, String((err as Error).message ?? err));
  }
}

export function SoundLibrary() {
  const [roots, setRoots] = useState<Root[]>([]);
  const [sounds, setSounds] = useState<Sound[]>([]);
  const [scanning, setScanning] = useState(false);
  const [kind, setKind] = useState<"all" | Kind | "fav">("all");
  const [category, setCategory] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [favs, setFavs] = useState<Set<string>>(new Set());
  const [durations, setDurations] = useState<Record<string, number>>(loadDurations);
  const [selected, setSelected] = useState<string | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [loop, setLoop] = useState(false);
  const [volume, setVolume] = useState(0.8);
  const audio = useRef<HTMLAudioElement | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  /* ---------- roots + scan ---------- */
  const scan = useCallback(async (rs: Root[]) => {
    setScanning(true);
    try {
      const files = await window.apex.scanAudioFiles(rs.map((r) => r.path));
      const byRoot = new Map(rs.map((r) => [r.path, r]));
      const list = files.map((f) => {
        const { kind: k, category: cat } = classify(byRoot.get(f.root) ?? { path: f.root, kind: "auto" }, f.relDir);
        return { path: f.path, name: f.name, title: prettyTitle(f.name), category: cat, kind: k, size: f.size, mtimeMs: f.mtimeMs };
      }).sort((a, b) => a.category.localeCompare(b.category) || a.title.localeCompare(b.title));
      setSounds(list);
    } catch (err) {
      useEditor.getState().toast("error", "Couldn't scan the sound library", String(err));
    } finally {
      setScanning(false);
    }
  }, []);

  useEffect(() => {
    void (async () => {
      const def = await window.apex.getSoundLibraryDir();
      const extra = await window.apex.getSetting<Root[]>("soundLibraryRoots", []);
      const rs = [{ path: def, kind: "auto" as const }, ...extra.filter((r) => r.path !== def)];
      setRoots(rs);
      setFavs(new Set(await window.apex.getSetting<string[]>("soundFavorites", [])));
      void scan(rs);
    })();
  }, [scan]);

  const addFolder = async (k: Kind | "auto") => {
    const [p] = await window.apex.openFileDialog({ title: "Add a sound folder", directory: true });
    if (!p || roots.some((r) => r.path === p)) return;
    const next = [...roots, { path: p, kind: k }];
    setRoots(next);
    await window.apex.setSetting("soundLibraryRoots", next.slice(1));
    void scan(next);
  };
  const removeFolder = async (p: string) => {
    const next = roots.filter((r) => r.path !== p);
    setRoots(next);
    await window.apex.setSetting("soundLibraryRoots", next.slice(1));
    void scan(next);
  };
  const toggleFav = (p: string) => {
    const n = new Set(favs);
    if (n.has(p)) n.delete(p); else n.add(p);
    setFavs(n);
    void window.apex.setSetting("soundFavorites", [...n]);
  };

  /* ---------- filtering ---------- */
  const visible = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return sounds.filter((s) =>
      (kind === "all" || (kind === "fav" ? favs.has(s.path) : s.kind === kind)) &&
      (!category || s.category === category || s.category.startsWith(category + " / ")) &&
      words.every((w) => (s.title + " " + s.category).toLowerCase().includes(w)));
  }, [sounds, kind, category, q, favs]);

  const categories = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of sounds) if (kind === "all" || kind === "fav" || s.kind === kind) m.set(s.category, (m.get(s.category) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [sounds, kind]);

  /* ---------- durations (lazy, cached by path+mtime) ---------- */
  useEffect(() => {
    let cancelled = false;
    const missing = visible.filter((s) => durations[`${s.path}|${s.mtimeMs}`] === undefined).slice(0, 40);
    if (!missing.length) return;
    void (async () => {
      const found: Record<string, number> = {};
      await Promise.all(missing.map((s) => new Promise<void>((resolve) => {
        const a = new Audio();
        a.preload = "metadata";
        const done = () => { a.removeAttribute("src"); a.load(); resolve(); };
        a.onloadedmetadata = () => { if (Number.isFinite(a.duration)) found[`${s.path}|${s.mtimeMs}`] = a.duration; done(); };
        a.onerror = () => { found[`${s.path}|${s.mtimeMs}`] = -1; done(); };
        a.src = window.apex.mediaUrl(s.path);
        setTimeout(done, 4000);
      })));
      if (cancelled || !Object.keys(found).length) return;
      setDurations((d) => { const n = { ...d, ...found }; saveDurations(n); return n; });
    })();
    return () => { cancelled = true; };
  }, [visible, durations]);

  /* ---------- preview ---------- */
  useEffect(() => {
    const a = new Audio();
    audio.current = a;
    a.ontimeupdate = () => setProgress(a.duration ? a.currentTime / a.duration : 0);
    a.onended = () => { setPlaying(null); setProgress(0); };
    return () => { a.pause(); a.removeAttribute("src"); a.load(); audio.current = null; };
  }, []);
  useEffect(() => { if (audio.current) audio.current.volume = volume; }, [volume]);
  useEffect(() => { if (audio.current) audio.current.loop = loop; }, [loop]);

  const play = (p: string) => {
    const a = audio.current; if (!a) return;
    if (playing === p) { a.pause(); setPlaying(null); return; }
    if (engine.getState() === "playing") engine.pause();
    a.src = window.apex.mediaUrl(p);
    a.currentTime = 0;
    void a.play().then(() => setPlaying(p)).catch((err) => useEditor.getState().toast("error", "Can't play this file", String(err)));
    setSelected(p);
  };

  // Keyboard: ↑/↓ to move, Space to preview, Enter to add (only while the list has focus).
  const onKey = (e: React.KeyboardEvent) => {
    const i = visible.findIndex((s) => s.path === selected);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault(); e.stopPropagation();
      const n = visible[Math.max(0, Math.min(visible.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
      if (n) { setSelected(n.path); if (playing) play(n.path); listRef.current?.querySelector(`[data-path="${CSS.escape(n.path)}"]`)?.scrollIntoView({ block: "nearest" }); }
    } else if (e.key === " " && selected) { e.preventDefault(); e.stopPropagation(); play(selected); }
    else if (e.key === "Enter" && selected) { e.preventDefault(); e.stopPropagation(); void placeSound(selected); }
  };

  const total = sounds.length;
  const sfxN = sounds.filter((s) => s.kind === "sfx").length;

  return (
    <div className="panel sound-lib">
      <div className="bin-toolbar">
        <input className="input" placeholder={`Search ${total.toLocaleString()} sounds`} value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="icon-btn" title="Rescan folders" onClick={() => void scan(roots)}><Icon name="rotate" /></button>
        <button className="icon-btn" title="Sound folders" onClick={(e) => showContextMenu(e, [
          { label: "Open library folder", onClick: () => void window.apex.openFolder(roots[0]?.path ?? "") },
          { separator: true },
          { label: "Add sound effects folder…", onClick: () => void addFolder("sfx") },
          { label: "Add music folder…", onClick: () => void addFolder("music") },
          { label: "Add mixed folder (auto-sort)…", onClick: () => void addFolder("auto") },
          ...(roots.length > 1 ? [{ separator: true } as const, ...roots.slice(1).map((r) => ({ label: `Remove ${r.path.split(/[\\/]/).pop()}`, onClick: () => void removeFolder(r.path) }))] : []),
        ])}><Icon name="folder" /></button>
      </div>
      <div className="sound-kinds">
        {([["all", `All ${total}`], ["sfx", `SFX ${sfxN}`], ["music", `Music ${total - sfxN}`], ["fav", `★ ${favs.size}`]] as const).map(([k, label]) => (
          <button key={k} className={`chip ${kind === k ? "active" : ""}`} onClick={() => { setKind(k); setCategory(null); }}>{label}</button>
        ))}
      </div>
      {categories.length > 1 && (
        <div className="sound-cats">
          <button className={`chip ${category === null ? "active" : ""}`} onClick={() => setCategory(null)}>All categories</button>
          {categories.map(([c, n]) => <button key={c} className={`chip ${category === c ? "active" : ""}`} onClick={() => setCategory(category === c ? null : c)} title={c}>{c} <span className="muted">{n}</span></button>)}
        </div>
      )}
      <div className="panel-body sound-list" ref={listRef} tabIndex={0} onKeyDown={onKey}>
        {scanning && !sounds.length && <div className="empty-state">Scanning…</div>}
        {!scanning && total === 0 && (
          <div className="drop-hint">
            <Icon name="music" size={26} /><br /><br />
            <strong>Your sound library is empty</strong><br />
            Put sound effects in <em>Sound Effects</em> and songs in <em>Music</em>. Subfolders become categories.<br /><br />
            <button className="btn" onClick={() => void window.apex.openFolder(roots[0]?.path ?? "")}>Open library folder</button>{" "}
            <button className="btn" onClick={() => void addFolder("auto")}>Add a folder…</button>
          </div>
        )}
        {visible.slice(0, 2000).map((s) => {
          const d = durations[`${s.path}|${s.mtimeMs}`];
          return (
            <div key={s.path} data-path={s.path} className={`sound-row ${selected === s.path ? "selected" : ""}`}
              draggable
              onDragStart={(e) => { e.dataTransfer.setData(FILE_PATHS_DRAG_TYPE, JSON.stringify([s.path])); e.dataTransfer.effectAllowed = "copy"; }}
              onClick={() => setSelected(s.path)}
              onDoubleClick={() => void placeSound(s.path)}
              onContextMenu={(e) => { setSelected(s.path); showContextMenu(e, [
                { label: playing === s.path ? "Stop preview" : "Preview", onClick: () => play(s.path) },
                { label: "Add at playhead", shortcut: "Enter", onClick: () => void placeSound(s.path) },
                { label: favs.has(s.path) ? "Remove from favorites" : "Add to favorites", onClick: () => toggleFav(s.path) },
                { separator: true },
                { label: "Show in folder", onClick: () => void window.apex.showItemInFolder(s.path) },
              ]); }}
              title={s.path}>
              <button className={`icon-btn small ${playing === s.path ? "active" : ""}`} onClick={(e) => { e.stopPropagation(); play(s.path); }} title="Preview (Space)">
                <Icon name={playing === s.path ? "pause" : "play"} />
              </button>
              <span className={`sound-kind ${s.kind}`}>{s.kind === "music" ? "♪" : "SFX"}</span>
              <span className="sound-title">{s.title}<span className="sound-cat">{s.category}</span></span>
              <span className="sound-dur">{d !== undefined && d < 0 ? "?" : fmt(d)}</span>
              <button className={`icon-btn small star ${favs.has(s.path) ? "active" : ""}`} onClick={(e) => { e.stopPropagation(); toggleFav(s.path); }} title="Favorite">{favs.has(s.path) ? "★" : "☆"}</button>
              {playing === s.path && <div className="sound-progress" style={{ width: `${progress * 100}%` }} />}
            </div>
          );
        })}
        {visible.length > 2000 && <div className="muted" style={{ padding: 8 }}>Showing 2,000 of {visible.length.toLocaleString()}. Refine your search to see more.</div>}
        {total > 0 && !visible.length && <div className="empty-state">No sounds match.</div>}
      </div>
      <div className="transport">
        <button className={`icon-btn ${loop ? "active" : ""}`} title="Loop preview" onClick={() => setLoop(!loop)}><Icon name="loop" /></button>
        <Icon name="speaker" size={14} />
        <input type="range" min={0} max={1} step={0.01} value={volume} onChange={(e) => setVolume(Number(e.target.value))} style={{ width: 80 }} title="Preview volume" />
        <span className="spacer" />
        <span className="muted" style={{ whiteSpace: "nowrap" }}>{visible.length.toLocaleString()} shown</span>
        <button className="btn" disabled={!selected} onClick={() => selected && void placeSound(selected)}>Add to timeline</button>
      </div>
    </div>
  );
}
