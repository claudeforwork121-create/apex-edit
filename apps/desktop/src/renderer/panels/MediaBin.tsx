import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { MediaAsset } from "@apex/contract";
import { flicksToSeconds, rationalToNumber } from "@apex/contract";
import { useEditor } from "../state/store";
import { engine } from "../engine";
import { importPaths, importCmd, addAssetToTimeline, addModelToScene } from "../commands";
import { Icon, type IconName } from "../ui/icons";
import { showContextMenu, formatBytes } from "../ui/common";

export const MEDIA_DRAG_TYPE = "application/x-apex-media";

const KIND_ICON: Record<MediaAsset["kind"], IconName> = { video: "film", audio: "music", image: "image", model3d: "cube" };

const fmtDur = (f: number) => {
  const s = flicksToSeconds(f);
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
};

const Thumb = memo(function Thumb({ asset }: { asset: MediaAsset }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let alive = true;
    if (asset.kind !== "video" && asset.kind !== "image") return;
    engine.getThumbnail(asset.id, Math.min(asset.duration / 3, asset.duration), 90).then((bmp) => {
      const c = ref.current;
      if (!alive || !c) { bmp.close(); return; }
      c.width = bmp.width; c.height = bmp.height;
      c.getContext("2d")?.drawImage(bmp, 0, 0);
      bmp.close();
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [asset.id, asset.kind, asset.duration, asset.path]);
  return (
    <div className="bin-thumb">
      {asset.kind === "video" || asset.kind === "image" ? <canvas ref={ref} /> : <Icon name={KIND_ICON[asset.kind]} size={30} />}
      <span className="kind">{asset.kind === "model3d" ? (asset.model?.format.toUpperCase() ?? "3D") : asset.kind[0]!.toUpperCase() + asset.kind.slice(1)}</span>
      {asset.duration > 0 && <span className="badge">{fmtDur(asset.duration)}</span>}
    </div>
  );
});

function meta(a: MediaAsset): string {
  if (a.video && a.kind === "video") return `${a.video.width}×${a.video.height} · ${rationalToNumber(a.video.fps).toFixed(2).replace(/\.00$/, "")} fps · ${a.video.codec.toUpperCase()}`;
  if (a.video && a.kind === "image") return `${a.video.width}×${a.video.height}`;
  if (a.audio) return `${a.audio.sampleRate / 1000} kHz · ${a.audio.channels} ch`;
  if (a.model) return `${a.model.triangleCount.toLocaleString()} tris${a.model.animations.length ? ` · ${a.model.animations.length} anim` : ""}${a.model.parts.length > 1 ? ` · ${a.model.parts.length} parts` : ""}`;
  return formatBytes(a.sizeBytes);
}

export function MediaBin({ header }: { header?: React.ReactNode } = {}) {
  const media = useEditor((s) => s.project.media);
  const bins = useEditor((s) => s.project.bins);
  const [binId, setBinId] = useState<string | null>(null);
  const [renamingBin, setRenamingBin] = useState<string | null>(null);
  const [dropBin, setDropBin] = useState<string | null>(null);
  const selected = useEditor((s) => s.selectedMediaIds);
  const workspace = useEditor((s) => s.workspace);
  const set = useEditor((s) => s.set);
  const [filter, setFilter] = useState("");
  const [kind, setKind] = useState<"all" | MediaAsset["kind"]>("all");
  const [dropActive, setDropActive] = useState(false);

  // Which bin each asset lives in (an asset is in at most one bin; none = project root).
  const binOf = useMemo(() => { const m = new Map<string, string>(); for (const b of bins) for (const id of b.mediaIds) m.set(id, b.id); return m; }, [bins]);
  const currentBin = bins.find((b) => b.id === binId) ?? null;
  const searching = filter.trim().length > 0;
  const list = useMemo(() => media.filter((m) => (kind === "all" || m.kind === kind) && m.name.toLowerCase().includes(filter.toLowerCase())
    && (searching || (binOf.get(m.id) ?? null) === binId)), [media, filter, kind, binOf, binId, searching]);
  const childBins = searching ? [] : bins.filter((b) => (b.parentId ?? null) === binId).sort((a, b) => a.name.localeCompare(b.name));
  const crumbs: { id: string | null; name: string }[] = [];
  for (let b = currentBin; b; b = bins.find((x) => x.id === b!.parentId) ?? null) crumbs.unshift({ id: b.id, name: b.name });
  crumbs.unshift({ id: null, name: "Project" });

  const newBin = () => {
    const id = Math.random().toString(36).slice(2, 14);
    useEditor.getState().apply("New bin", (d) => { d.bins.push({ id, name: "New Bin", ...(binId ? { parentId: binId } : {}), mediaIds: [] }); });
    setRenamingBin(id);
  };
  const moveToBin = (ids: string[], target: string | null) => useEditor.getState().apply("Move to bin", (d) => {
    for (const b of d.bins) b.mediaIds = b.mediaIds.filter((x) => !ids.includes(x));
    if (target) d.bins.find((b) => b.id === target)?.mediaIds.push(...ids);
  });
  const deleteBin = (id: string) => useEditor.getState().apply("Delete bin", (d) => {
    // Contents (media and sub-bins) move up to the deleted bin's parent.
    const b = d.bins.find((x) => x.id === id); if (!b) return;
    const parent = b.parentId ? d.bins.find((x) => x.id === b.parentId) : undefined;
    if (parent) parent.mediaIds.push(...b.mediaIds);
    for (const c of d.bins) if (c.parentId === id) { if (b.parentId) c.parentId = b.parentId; else delete c.parentId; }
    d.bins = d.bins.filter((x) => x.id !== id);
  });

  const select = (id: string, e: React.MouseEvent) => {
    if (e.ctrlKey || e.metaKey) set({ selectedMediaIds: selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id] });
    else if (e.shiftKey && selected.length) {
      const a = list.findIndex((m) => m.id === selected[selected.length - 1]); const b = list.findIndex((m) => m.id === id);
      const [lo, hi] = a < b ? [a, b] : [b, a];
      set({ selectedMediaIds: list.slice(lo, hi + 1).map((m) => m.id) });
    } else set({ selectedMediaIds: [id] });
  };

  const openInSource = (a: MediaAsset) => {
    if (a.kind === "model3d") {
      if (workspace === "scene") addModelToScene(a);
      else addAssetToTimeline(a, useEditor.getState().playhead);
      return;
    }
    set({ sourceMediaId: a.id, monitorTab: "source" });
  };

  const relink = async (a: MediaAsset) => {
    const [p] = await window.apex.openFileDialog({ title: `Relink ${a.name}` });
    if (!p) return;
    try {
      const fresh = await engine.relink(a.id, p);
      useEditor.getState().apply("Relink media", (d) => { const i = d.media.findIndex((m) => m.id === a.id); if (i >= 0) d.media[i] = { ...fresh, id: a.id, offline: false }; });
    } catch (err) { useEditor.getState().toast("error", "Relink failed", String(err)); }
  };

  const remove = (ids: string[]) => {
    const st = useEditor.getState();
    const used = st.project.sequences.some((q) => [...q.videoTracks, ...q.audioTracks].some((t) => t.clips.some((c) => c.type === "media" && ids.includes(c.mediaId))))
      || st.project.scenes.some((sc) => sc.objects.some((o) => o.kind === "model" && ids.includes(o.mediaId)));
    if (used && !window.confirm("Some of these files are used in the timeline or a 3D scene. Remove them and every clip that uses them?")) return;
    st.apply("Remove media", (d) => {
      d.media = d.media.filter((m) => !ids.includes(m.id));
      for (const q of d.sequences) for (const t of [...q.videoTracks, ...q.audioTracks]) t.clips = t.clips.filter((c) => !(c.type === "media" && ids.includes(c.mediaId)));
      for (const sc of d.scenes) sc.objects = sc.objects.filter((o) => !(o.kind === "model" && ids.includes(o.mediaId)));
    });
    st.set({ selectedMediaIds: [] });
  };

  const onContext = (e: React.MouseEvent, a: MediaAsset) => {
    if (!selected.includes(a.id)) set({ selectedMediaIds: [a.id] });
    const ids = selected.includes(a.id) ? selected : [a.id];
    showContextMenu(e, [
      { label: a.kind === "model3d" ? (workspace === "scene" ? "Add to Scene" : "Add to Timeline as 3D Scene") : "Open in Source Monitor", onClick: () => openInSource(a) },
      { label: "Insert at Playhead", disabled: a.offline, onClick: () => addAssetToTimeline(a, useEditor.getState().playhead, 0, 0, "insert") },
      { label: "Overwrite at Playhead", disabled: a.offline, onClick: () => addAssetToTimeline(a, useEditor.getState().playhead) },
      { separator: true },
      { label: binId ? "Move out of this bin" : "Move to new bin", onClick: () => {
        if (binId) { const parent = currentBin?.parentId ?? null; moveToBin(ids, parent); return; }
        const id = Math.random().toString(36).slice(2, 14);
        useEditor.getState().apply("New bin", (d) => { d.bins.push({ id, name: "New Bin", mediaIds: [] }); });
        moveToBin(ids, id); setRenamingBin(id);
      } },
      { label: "Create Proxy (½ res)", disabled: a.kind !== "video" || a.offline, onClick: () => void engine.generateProxy(a.id, 0.5).catch((err) => useEditor.getState().toast("error", "Proxy failed", String(err))) },
      { label: "Relink…", onClick: () => void relink(a) },
      { label: "Show in Explorer", onClick: () => void window.apex.showItemInFolder(a.path) },
      { separator: true },
      { label: ids.length > 1 ? `Remove ${ids.length} items` : "Remove", onClick: () => remove(ids) },
    ]);
  };

  return (
    <div className={`panel ${dropActive ? "drop-active" : ""}`}
      onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDropActive(true); } }}
      onDragLeave={() => setDropActive(false)}
      onDrop={(e) => {
        e.preventDefault(); setDropActive(false);
        const paths = [...e.dataTransfer.files].map((f) => window.apex.pathForFile(f)).filter(Boolean);
        if (paths.length) { const before = useEditor.getState().selectedMediaIds; void importPaths(paths).then(() => { const now = useEditor.getState().selectedMediaIds; if (binId && now !== before) moveToBin(now, binId); }); }
      }}>
      <div className="panel-head">
        {header ?? <span className="panel-title">Media</span>}
        <span className="spacer" />
        <button className="icon-btn" title="New bin" onClick={newBin}><Icon name="folder" /></button>
        <button className="icon-btn" title="Import media (Ctrl+I)" onClick={() => { const before = useEditor.getState().selectedMediaIds; void importCmd(false).then(() => { const now = useEditor.getState().selectedMediaIds; if (binId && now !== before) moveToBin(now, binId); }); }}><Icon name="import" /></button>
        <button className="icon-btn" title="Import 3D model (Ctrl+Shift+I)" onClick={() => void importCmd(true)}><Icon name="cube" /></button>
      </div>
      <div className="bin-toolbar">
        <input className="input" placeholder="Search media" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <select className="input" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} style={{ flex: "0 0 86px" }}>
          <option value="all">All</option><option value="video">Video</option><option value="audio">Audio</option><option value="image">Images</option><option value="model3d">3D</option>
        </select>
      </div>
      {(bins.length > 0 || binId) && !searching && (
        <div className="bin-crumbs">
          {crumbs.map((c, i) => (
            <span key={c.id ?? "root"} className="crumb"
              onDragOver={(e) => { if (e.dataTransfer.types.includes(MEDIA_DRAG_TYPE)) e.preventDefault(); }}
              onDrop={(e) => { e.preventDefault(); const ids = JSON.parse(e.dataTransfer.getData(MEDIA_DRAG_TYPE) || "[]") as string[]; if (ids.length) moveToBin(ids, c.id); }}
              onClick={() => setBinId(c.id)}>{i > 0 && <span className="muted"> › </span>}{c.name}</span>
          ))}
        </div>
      )}
      <div className="panel-body" onPointerDown={(e) => { if (e.target === e.currentTarget) set({ selectedMediaIds: [] }); }}
        onContextMenu={(e) => { if (e.target === e.currentTarget || (e.target as HTMLElement).classList.contains("bin-grid")) showContextMenu(e, [{ label: "New Bin", onClick: newBin }, { label: "Import…", onClick: () => void importCmd(false) }]); }}>
        {media.length === 0 && bins.length === 0 ? (
          <div className="drop-hint">
            <Icon name="import" size={26} /><br /><br />
            <strong>Drop files here</strong><br />
            Video, audio, images, or 3D models<br />(STL, OBJ, FBX, glTF, STEP…)<br /><br />
            <button className="btn" onClick={() => void importCmd(false)}>Import…</button>
          </div>
        ) : (
          <div className="bin-grid">
            {childBins.map((b) => {
              const count = b.mediaIds.length + bins.filter((x) => x.parentId === b.id).length;
              return (
                <div key={b.id} className={`bin-item folder ${dropBin === b.id ? "selected" : ""}`}
                  onDoubleClick={() => { setBinId(b.id); set({ selectedMediaIds: [] }); }}
                  onDragOver={(e) => { if (e.dataTransfer.types.includes(MEDIA_DRAG_TYPE)) { e.preventDefault(); setDropBin(b.id); } }}
                  onDragLeave={() => setDropBin(null)}
                  onDrop={(e) => { e.preventDefault(); e.stopPropagation(); setDropBin(null); const ids = JSON.parse(e.dataTransfer.getData(MEDIA_DRAG_TYPE) || "[]") as string[]; if (ids.length) moveToBin(ids, b.id); }}
                  onContextMenu={(e) => showContextMenu(e, [
                    { label: "Open", onClick: () => setBinId(b.id) },
                    { label: "Rename", onClick: () => setRenamingBin(b.id) },
                    { separator: true },
                    { label: "Delete bin (keeps its media)", onClick: () => deleteBin(b.id) },
                  ])}>
                  <div className="bin-thumb"><Icon name="folder" size={34} /><span className="badge">{count}</span></div>
                  <div className="bin-name">
                    {renamingBin === b.id ? (
                      <input className="input" autoFocus defaultValue={b.name} style={{ width: "100%" }}
                        onBlur={(e) => { const v = e.target.value.trim(); setRenamingBin(null); if (v && v !== b.name) useEditor.getState().apply("Rename bin", (d) => { const x = d.bins.find((y) => y.id === b.id); if (x) x.name = v; }); }}
                        onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setRenamingBin(null); }} />
                    ) : b.name}
                  </div>
                  <div className="bin-meta">Bin · {count} item{count === 1 ? "" : "s"}</div>
                </div>
              );
            })}
            {list.map((a) => (
              <div key={a.id} className={`bin-item ${selected.includes(a.id) ? "selected" : ""} ${a.offline ? "offline" : ""}`}
                draggable={!a.offline}
                onDragStart={(e) => {
                  const ids = selected.includes(a.id) ? selected : [a.id];
                  e.dataTransfer.setData(MEDIA_DRAG_TYPE, JSON.stringify(ids));
                  e.dataTransfer.effectAllowed = "copy";
                }}
                onClick={(e) => select(a.id, e)}
                onDoubleClick={() => openInSource(a)}
                onContextMenu={(e) => onContext(e, a)}
                title={a.path}>
                <Thumb asset={a} />
                <div className="bin-name">{a.name}</div>
                <div className="bin-meta">{meta(a)}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
