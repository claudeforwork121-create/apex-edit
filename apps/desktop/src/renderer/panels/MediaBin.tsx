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
      <span className="kind">{asset.kind === "model3d" ? (asset.model?.format.toUpperCase() ?? "3D") : asset.kind.toUpperCase()}</span>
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
  const selected = useEditor((s) => s.selectedMediaIds);
  const workspace = useEditor((s) => s.workspace);
  const set = useEditor((s) => s.set);
  const [filter, setFilter] = useState("");
  const [kind, setKind] = useState<"all" | MediaAsset["kind"]>("all");
  const [dropActive, setDropActive] = useState(false);

  const list = useMemo(() => media.filter((m) => (kind === "all" || m.kind === kind) && m.name.toLowerCase().includes(filter.toLowerCase())), [media, filter, kind]);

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
        if (paths.length) void importPaths(paths);
      }}>
      <div className="panel-head">
        {header ?? <span className="panel-title">Media</span>}
        <span className="spacer" />
        <button className="icon-btn" title="Import media (Ctrl+I)" onClick={() => void importCmd(false)}><Icon name="import" /></button>
        <button className="icon-btn" title="Import 3D model (Ctrl+Shift+I)" onClick={() => void importCmd(true)}><Icon name="cube" /></button>
      </div>
      <div className="bin-toolbar">
        <input className="input" placeholder="Search media" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <select className="input" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} style={{ flex: "0 0 86px" }}>
          <option value="all">All</option><option value="video">Video</option><option value="audio">Audio</option><option value="image">Images</option><option value="model3d">3D</option>
        </select>
      </div>
      <div className="panel-body" onPointerDown={(e) => { if (e.target === e.currentTarget) set({ selectedMediaIds: [] }); }}>
        {media.length === 0 ? (
          <div className="drop-hint">
            <Icon name="import" size={26} /><br /><br />
            <strong>Drop files here</strong><br />
            Video, audio, images, or 3D models<br />(STL, OBJ, FBX, glTF, STEP…)<br /><br />
            <button className="btn" onClick={() => void importCmd(false)}>Import…</button>
          </div>
        ) : (
          <div className="bin-grid">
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
