import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { produce } from "immer";
import type { Track, Flicks, Sequence, Clip } from "@apex/contract";
import { FLICKS_PER_SECOND, secondsToFlicks, flicksToSeconds, snapToFrame, frameDuration } from "@apex/contract";
import { useEditor, activeSequence } from "../../state/store";
import { engine } from "../../engine";
import { run, seekTo, addAssetToTimeline, importPaths } from "../../commands";
import { Icon } from "../../ui/icons";
import { showContextMenu, useElementSize } from "../../ui/common";
import { shortcutFor } from "../../shortcuts";
import { MEDIA_DRAG_TYPE } from "../MediaBin";
import { FILE_PATHS_DRAG_TYPE } from "../SoundLibrary";
import { ClipView } from "./ClipView";
import { Ruler, markerColor } from "./Ruler";
import {
  findClip, expandLinked, moveClips, trimClip, snapPoints, snap, sequenceDuration, splitAt, clipEnd, findTrack,
} from "../../model/edit";
import { newTrack } from "../../model/factory";

const DEFAULT_VIDEO_H = 64;
const DEFAULT_AUDIO_H = 52;
const DIVIDER_H = 6;
const SNAP_PX = 8;

interface Row { track: Track; kind: "video" | "audio"; index: number; top: number; height: number }

/** Visual row layout: video tracks top-down from highest index, divider, then audio tracks. */
function layoutRows(seq: Sequence): { rows: Row[]; dividerTop: number; total: number } {
  const rows: Row[] = [];
  let y = 0;
  for (let i = seq.videoTracks.length - 1; i >= 0; i--) {
    const t = seq.videoTracks[i]!; const h = t.heightPx ?? DEFAULT_VIDEO_H;
    rows.push({ track: t, kind: "video", index: i, top: y, height: h }); y += h;
  }
  const dividerTop = y; y += DIVIDER_H;
  for (let i = 0; i < seq.audioTracks.length; i++) {
    const t = seq.audioTracks[i]!; const h = t.heightPx ?? DEFAULT_AUDIO_H;
    rows.push({ track: t, kind: "audio", index: i, top: y, height: h }); y += h;
  }
  return { rows, dividerTop, total: y };
}

type Drag =
  | { type: "move"; base: ReturnType<typeof useEditor.getState>["project"]; ids: Set<string>; startX: number; startY: number; anchorStart: Flicks; anchorEnd: Flicks; row: Row; moved: boolean; alt: boolean }
  | { type: "trim"; base: ReturnType<typeof useEditor.getState>["project"]; clipId: string; edge: "start" | "end"; startX: number; ripple: boolean; edgeT: Flicks }
  | { type: "slip"; base: ReturnType<typeof useEditor.getState>["project"]; clipId: string; startX: number }
  | { type: "marquee"; x0: number; y0: number; x1: number; y1: number; additive: boolean; initial: string[] }
  | { type: "scrub" }
  | { type: "pan"; startX: number; scroll0: number; startY: number; scrollY0: number }
  | { type: "trackResize"; trackId: string; startY: number; h0: number };

export function Timeline() {
  const seq = useEditor(activeSequence);
  const media = useEditor((s) => s.project.media);
  const sequences = useEditor((s) => s.project.sequences);
  const pxPerSecond = useEditor((s) => s.pxPerSecond);
  const scrollX = useEditor((s) => s.scrollX);
  const playhead = useEditor((s) => s.playhead);
  const playing = useEditor((s) => s.playing);
  const selected = useEditor((s) => s.selectedClips);
  const selectedTrackId = useEditor((s) => s.selectedTrackId);
  const tool = useEditor((s) => s.tool);
  const snapping = useEditor((s) => s.snapping);
  const set = useEditor((s) => s.set);

  const [areaRef, areaSize] = useElementSize<HTMLDivElement>();
  const scrollRef = useRef<HTMLDivElement>(null);
  const headersRef = useRef<HTMLDivElement>(null);
  const [scrollY, setScrollY] = useState(0);
  const drag = useRef<Drag | null>(null);
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [snapLine, setSnapLine] = useState<number | null>(null);
  const [hoverX, setHoverX] = useState<number | null>(null);
  const [dropGhost, setDropGhost] = useState<{ top: number; height: number; left: number; width: number } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [selectedTransition, setSelectedTransition] = useState<string | null>(null);

  const fps = seq.settings.fps;
  const frame = frameDuration(fps);
  const { rows, dividerTop, total } = useMemo(() => layoutRows(seq), [seq]);
  const mediaById = useMemo(() => new Map(media.map((m) => [m.id, m])), [media]);
  const selSet = useMemo(() => new Set(selected), [selected]);
  const duration = sequenceDuration(seq);

  const tToX = useCallback((t: Flicks) => (t / FLICKS_PER_SECOND) * pxPerSecond - scrollX, [pxPerSecond, scrollX]);
  const xToT = useCallback((x: number) => Math.max(0, Math.round(((x + scrollX) / pxPerSecond) * FLICKS_PER_SECOND)), [pxPerSecond, scrollX]);

  const rowAtY = (y: number): Row | null => rows.find((r) => y >= r.top && y < r.top + r.height) ?? null;
  const localPoint = (e: { clientX: number; clientY: number }) => {
    const r = scrollRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top + scrollRef.current!.scrollTop };
  };

  /* ---------- keep playhead in view during playback ---------- */
  useEffect(() => {
    if (!playing || !areaSize.width) return;
    const x = tToX(playhead);
    if (x > areaSize.width - 40) set({ scrollX: scrollX + areaSize.width * 0.8 });
    else if (x < 0) set({ scrollX: Math.max(0, scrollX + x - 40) });
  }, [playhead, playing, areaSize.width, scrollX, tToX, set]);

  /* ---------- zoom to fit ---------- */
  useEffect(() => {
    const fit = () => {
      const d = Math.max(flicksToSeconds(sequenceDuration(activeSequence(useEditor.getState()))), 10);
      const w = areaRef.current?.clientWidth ?? 800;
      useEditor.setState({ pxPerSecond: Math.max(0.5, (w - 40) / d), scrollX: 0 });
    };
    window.addEventListener("apex:zoom-fit", fit);
    return () => window.removeEventListener("apex:zoom-fit", fit);
  }, [areaRef]);

  /* ---------- wheel: ctrl = zoom at cursor, shift/horizontal = pan ---------- */
  useEffect(() => {
    const el = areaRef.current; if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const st = useEditor.getState();
      if (e.ctrlKey || e.altKey) {
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const tAt = (x + st.scrollX) / st.pxPerSecond;
        const factor = Math.exp(-e.deltaY * 0.0025);
        const pps = Math.min(20000, Math.max(0.5, st.pxPerSecond * factor));
        useEditor.setState({ pxPerSecond: pps, scrollX: Math.max(0, tAt * pps - x) });
      } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        e.preventDefault();
        const d = e.shiftKey ? e.deltaY : e.deltaX;
        useEditor.setState({ scrollX: Math.max(0, st.scrollX + d) });
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [areaRef]);

  /* ---------- pointer interactions ---------- */

  const snapT = (t: Flicks, exclude: Set<string>): Flicks => {
    if (!snapping) { setSnapLine(null); return snapToFrame(t, fps); }
    const pts = snapPoints(activeSequence(useEditor.getState()), useEditor.getState().playhead, exclude);
    const r = snap(t, pts, secondsToFlicks(SNAP_PX / pxPerSecond));
    setSnapLine(r.snapped ? tToX(r.t) : null);
    return r.snapped ? r.t : snapToFrame(t, fps);
  };

  const onAreaPointerDown = (e: React.PointerEvent) => {
    if (e.button === 1 || tool === "hand") {
      drag.current = { type: "pan", startX: e.clientX, scroll0: scrollX, startY: e.clientY, scrollY0: scrollRef.current?.scrollTop ?? 0 };
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); return;
    }
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    const p = localPoint(e);
    const row = rowAtY(p.y);

    // Transition handle
    const transOf = target.closest("[data-transition-of]")?.getAttribute("data-transition-of");
    if (transOf) { setSelectedTransition(transOf); set({ selectedClips: [] }); return; }
    setSelectedTransition(null);

    const clipEl = target.closest("[data-clip-id]") as HTMLElement | null;
    const clipId = clipEl?.getAttribute("data-clip-id") ?? null;
    const edge = target.getAttribute("data-edge") as "start" | "end" | null;
    const st = useEditor.getState();

    if (row) set({ selectedTrackId: row.track.id });

    if (clipId && row) {
      const ref = findClip(seq, clipId);
      if (!ref) return;
      if (row.track.locked) { st.toast("info", "Track is locked"); return; }

      if (tool === "razor") {
        const t = snapT(xToT(p.x), new Set());
        const ids = e.shiftKey ? undefined : expandLinked(seq, [clipId]);
        st.apply("Razor", (d) => { const q = d.sequences.find((x) => x.id === d.activeSequenceId)!; splitAt(q, t, ids); });
        return;
      }

      // Selection
      let ids: string[];
      if (e.ctrlKey || e.metaKey) ids = selSet.has(clipId) ? selected.filter((x) => x !== clipId) : [...selected, clipId];
      else if (e.shiftKey) ids = selSet.has(clipId) ? selected : [...selected, clipId];
      else ids = selSet.has(clipId) ? selected : [clipId];
      const linked = e.altKey ? new Set(ids) : expandLinked(seq, ids);
      set({ selectedClips: [...linked] });
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);

      if (tool === "slip" && ref.clip.type === "media") {
        st.beginGesture();
        drag.current = { type: "slip", base: st.project, clipId, startX: e.clientX };
        return;
      }
      if (edge) {
        st.beginGesture();
        drag.current = { type: "trim", base: st.project, clipId, edge, startX: e.clientX, ripple: tool === "ripple" || e.shiftKey, edgeT: edge === "start" ? ref.clip.start : clipEnd(ref.clip) };
        return;
      }
      st.beginGesture();
      drag.current = { type: "move", base: st.project, ids: linked, startX: e.clientX, startY: e.clientY, anchorStart: ref.clip.start, anchorEnd: clipEnd(ref.clip), row, moved: false, alt: e.altKey };
      return;
    }

    // Empty space: marquee select (and click moves playhead)
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { type: "marquee", x0: p.x, y0: p.y, x1: p.x, y1: p.y, additive: e.shiftKey || e.ctrlKey, initial: e.shiftKey || e.ctrlKey ? selected : [] };
    if (!e.shiftKey && !e.ctrlKey) set({ selectedClips: [] });
  };

  const onAreaPointerMove = (e: React.PointerEvent) => {
    const p = scrollRef.current ? localPoint(e) : { x: 0, y: 0 };
    if (tool === "razor") setHoverX(p.x); else if (hoverX !== null) setHoverX(null);
    const d = drag.current; if (!d) return;
    const st = useEditor.getState();

    if (d.type === "pan") {
      useEditor.setState({ scrollX: Math.max(0, d.scroll0 - (e.clientX - d.startX)) });
      if (scrollRef.current) scrollRef.current.scrollTop = d.scrollY0 - (e.clientY - d.startY);
      return;
    }
    if (d.type === "marquee") {
      d.x1 = p.x; d.y1 = p.y;
      const x = Math.min(d.x0, d.x1), y = Math.min(d.y0, d.y1), w = Math.abs(d.x1 - d.x0), h = Math.abs(d.y1 - d.y0);
      if (w < 3 && h < 3) return;
      setMarquee({ x, y, w, h });
      const t0 = xToT(x), t1 = xToT(x + w);
      const hit: string[] = [];
      for (const r of rows) {
        if (r.top + r.height < y || r.top > y + h) continue;
        for (const c of r.track.clips) if (clipEnd(c) > t0 && c.start < t1) hit.push(c.id);
      }
      set({ selectedClips: [...new Set([...d.initial, ...hit])] });
      return;
    }
    if (d.type === "move") {
      const dx = e.clientX - d.startX, dy = e.clientY - d.startY;
      if (!d.moved && Math.abs(dx) < 3 && Math.abs(dy) < 4) return;
      d.moved = true;
      const rawDelta = Math.round((dx / pxPerSecond) * FLICKS_PER_SECOND);
      // Snap whichever edge of the grabbed clip is closer to a snap point.
      let delta = snapToFrame(rawDelta, fps);
      setSnapLine(null);
      if (snapping) {
        const pts = snapPoints(activeSequence(st), st.playhead, d.ids);
        const thr = secondsToFlicks(SNAP_PX / pxPerSecond);
        const a = snap(d.anchorStart + rawDelta, pts, thr), b = snap(d.anchorEnd + rawDelta, pts, thr);
        const pick = a.snapped && (!b.snapped || Math.abs(a.t - d.anchorStart - rawDelta) <= Math.abs(b.t - d.anchorEnd - rawDelta)) ? { r: a, anchor: d.anchorStart } : b.snapped ? { r: b, anchor: d.anchorEnd } : null;
        if (pick) { delta = pick.r.t - pick.anchor; setSnapLine(tToX(pick.r.t)); }
      }
      const overRow = rowAtY(p.y);
      const trackDelta = { video: 0, audio: 0 };
      if (overRow && overRow.kind === d.row.kind) trackDelta[d.row.kind] = overRow.index - d.row.index;
      const next = produce(d.base, (draft) => {
        const q = draft.sequences.find((x) => x.id === draft.activeSequenceId)!;
        moveClips(q, d.ids, delta, trackDelta);
      });
      useEditor.setState({ project: next });
      return;
    }
    if (d.type === "trim") {
      const dx = e.clientX - d.startX;
      const target = snapT(d.edgeT + Math.round((dx / pxPerSecond) * FLICKS_PER_SECOND), new Set([d.clipId]));
      const delta = target - d.edgeT;
      const baseSeq = d.base.sequences.find((x) => x.id === d.base.activeSequenceId)!;
      const ids = [...expandLinked(baseSeq, [d.clipId])];
      const next = produce(d.base, (draft) => {
        const q = draft.sequences.find((x) => x.id === draft.activeSequenceId)!;
        for (const id of ids) {
          const r = findClip(q, id); if (!r) continue;
          const m = r.clip.type === "media" ? mediaById.get(r.clip.mediaId) : undefined;
          trimClip(q, id, d.edge, delta, frame, m, d.ripple ? "ripple" : "normal");
        }
      });
      useEditor.setState({ project: next });
      return;
    }
    if (d.type === "slip") {
      const dx = e.clientX - d.startX;
      const delta = Math.round((dx / pxPerSecond) * FLICKS_PER_SECOND);
      const next = produce(d.base, (draft) => {
        const q = draft.sequences.find((x) => x.id === draft.activeSequenceId)!;
        for (const id of expandLinked(q, [d.clipId])) {
          const r = findClip(q, id); if (!r || r.clip.type !== "media") continue;
          const m = mediaById.get(r.clip.mediaId);
          const maxIn = m && m.duration > 0 ? m.duration - r.clip.duration * Math.abs(r.clip.speed) : Infinity;
          r.clip.sourceIn = Math.max(0, Math.min(maxIn, r.clip.sourceIn - delta));
        }
      });
      useEditor.setState({ project: next });
      const ref = findClip(activeSequence(useEditor.getState()), d.clipId);
      if (ref) void engine.seek(ref.clip.start); // show the new in-frame
      return;
    }
    if (d.type === "trackResize") {
      const h = Math.max(28, Math.min(240, d.h0 + (e.clientY - d.startY)));
      st.applyTransient((draft) => {
        const q = draft.sequences.find((x) => x.id === draft.activeSequenceId)!;
        const t = findTrack(q, d.trackId); if (t) t.track.heightPx = h;
      });
    }
  };

  const onAreaPointerUp = (e: React.PointerEvent) => {
    const d = drag.current; drag.current = null;
    setSnapLine(null); setMarquee(null);
    const st = useEditor.getState();
    if (!d) return;
    if (d.type === "move") {
      if (d.moved) st.commitGesture(d.ids.size > 1 ? `Move ${d.ids.size} clips` : "Move clip");
      else st.cancelGesture();
    } else if (d.type === "trim") st.commitGesture(d.ripple ? "Ripple trim" : "Trim");
    else if (d.type === "slip") st.commitGesture("Slip");
    else if (d.type === "trackResize") { /* UI-only; not worth an undo step */ }
    else if (d.type === "marquee") {
      if (Math.abs(d.x1 - d.x0) < 3 && Math.abs(d.y1 - d.y0) < 3) void seekTo(snapT(xToT(d.x0), new Set()));
    }
    void e;
  };

  /* ---------- ruler scrubbing ---------- */
  const onRulerDown = (e: React.PointerEvent) => {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { type: "scrub" };
    if (engine.getState() === "playing") engine.pause();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    void seekTo(xToT(e.clientX - r.left));
  };
  const onRulerMove = (e: React.PointerEvent) => {
    if (drag.current?.type !== "scrub") return;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const t = snapping ? snap(xToT(e.clientX - r.left), snapPoints(seq, -1, new Set()), secondsToFlicks(SNAP_PX / pxPerSecond)).t : xToT(e.clientX - r.left);
    void seekTo(t);
  };
  const onRulerUp = () => { drag.current = null; };

  /* ---------- drag & drop from the media bin / Explorer ---------- */
  const dropTarget = (e: React.DragEvent) => {
    const p = localPoint(e);
    const row = rowAtY(p.y);
    return { row, t: snapToFrame(xToT(p.x), fps), p };
  };
  const onDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes(MEDIA_DRAG_TYPE) && !e.dataTransfer.types.includes(FILE_PATHS_DRAG_TYPE) && !e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    const { row, t } = dropTarget(e);
    if (!row) { setDropGhost(null); return; }
    setDropGhost({ top: row.top, height: row.height, left: tToX(t), width: Math.max(40, 5 * pxPerSecond) });
  };
  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDropGhost(null);
    const { row, t } = dropTarget(e);
    const vIdx = row?.kind === "video" ? row.index : 0;
    const aIdx = row?.kind === "audio" ? row.index : 0;
    const mode = e.ctrlKey ? "insert" : "overwrite";
    const ids = e.dataTransfer.getData(MEDIA_DRAG_TYPE);
    if (ids) {
      let at = t;
      for (const id of JSON.parse(ids) as string[]) {
        const a = mediaById.get(id); if (!a) continue;
        addAssetToTimeline(a, at, vIdx, aIdx, mode);
        at += a.duration > 0 ? a.duration : secondsToFlicks(5);
      }
      return;
    }
    const libPaths = e.dataTransfer.getData(FILE_PATHS_DRAG_TYPE);
    const paths = libPaths ? (JSON.parse(libPaths) as string[]) : [...e.dataTransfer.files].map((f) => window.apex.pathForFile(f)).filter(Boolean);
    if (paths.length) {
      await importPaths(paths, { trackIndex: row?.index ?? 0, kind: row?.kind ?? "video", t });
    }
  };

  /* ---------- context menus ---------- */
  const onContextMenu = (e: React.MouseEvent) => {
    const clipId = (e.target as HTMLElement).closest("[data-clip-id]")?.getAttribute("data-clip-id");
    const transOf = (e.target as HTMLElement).closest("[data-transition-of]")?.getAttribute("data-transition-of");
    const st = useEditor.getState();
    if (transOf) {
      showContextMenu(e, [
        { label: "Remove Transition", onClick: () => st.apply("Remove transition", (d) => { const q = d.sequences.find((x) => x.id === d.activeSequenceId)!; const r = findClip(q, transOf); if (r) delete r.clip.transitionIn; }) },
      ]);
      return;
    }
    if (clipId) {
      if (!selSet.has(clipId)) set({ selectedClips: [...expandLinked(seq, [clipId])] });
      const ref = findClip(seq, clipId);
      const isScene = ref?.clip.type === "scene3d";
      showContextMenu(e, [
        { label: "Cut", shortcut: "Ctrl+X", onClick: () => run("edit.cut") },
        { label: "Copy", shortcut: "Ctrl+C", onClick: () => run("edit.copy") },
        { label: "Duplicate", shortcut: "Ctrl+D", onClick: () => run("edit.duplicate") },
        { separator: true },
        { label: "Split at Playhead", shortcut: "S", onClick: () => run("clip.split") },
        { label: "Speed / Duration…", shortcut: "Ctrl+R", disabled: ref?.clip.type !== "media", onClick: () => run("clip.speed") },
        { label: ref?.clip.enabled ? "Disable" : "Enable", shortcut: "Shift+E", onClick: () => run("clip.toggleEnabled") },
        { label: ref?.clip.linkGroup ? "Unlink" : "Link", shortcut: "Ctrl+L", onClick: () => run("clip.toggleLink") },
        { label: "Add Cross Dissolve", shortcut: "Ctrl+T", onClick: () => run("clip.addTransition") },
        ...(isScene ? [{ separator: true }, { label: "Edit 3D Scene", onClick: () => { if (ref?.clip.type === "scene3d") set({ editingSceneId: ref.clip.sceneId, workspace: "scene" }); } }] : []),
        ...(ref?.clip.type === "media" ? [{ separator: true }, { label: "Reveal in Media Panel", onClick: () => { if (ref.clip.type === "media") set({ selectedMediaIds: [ref.clip.mediaId] }); } }] : []),
        ...(ref?.clip.type === "sequence" ? [{ separator: true }, { label: "Open Sequence", onClick: () => run("sequence.openNested") },
          ...multicamItems(ref.clip, sequences)] : []),
        { separator: true },
        { label: "Nest Selection", shortcut: "Alt+N", onClick: () => run("clip.nest") },
        { label: "Create Multicam Clip", shortcut: "Alt+M", onClick: () => run("clip.multicam") },
        { separator: true },
        { label: "Delete", shortcut: "Del", onClick: () => run("edit.delete") },
        { label: "Ripple Delete", shortcut: "Shift+Del", onClick: () => run("edit.rippleDelete") },
      ]);
      return;
    }
    const p = localPoint(e);
    const t = xToT(p.x);
    showContextMenu(e, [
      { label: "Paste", shortcut: "Ctrl+V", onClick: () => { void seekTo(t).then(() => run("edit.paste")); } },
      { label: "Close Gap", onClick: () => { void seekTo(t).then(() => run("clip.closeGap")); } },
      { separator: true },
      { label: "Add Text", onClick: () => run("clip.addText") },
      { label: "Add Solid Color", onClick: () => run("clip.addSolid") },
      { label: "Add Adjustment Layer", onClick: () => run("clip.addAdjustment") },
      { label: "New 3D Scene", onClick: () => run("scene.new") },
      { separator: true },
      { label: "Add Marker", shortcut: "M", onClick: () => run("sequence.addMarker") },
    ]);
  };

  const trackMenu = (e: React.MouseEvent, row: Row) => {
    const st = useEditor.getState();
    const mutateTracks = (label: string, fn: (q: Sequence) => void) => st.apply(label, (d) => fn(d.sequences.find((x) => x.id === d.activeSequenceId)!));
    showContextMenu(e, [
      { label: "Rename", onClick: () => setRenaming(row.track.id) },
      { label: `Add ${row.kind === "video" ? "Video" : "Audio"} Track Above`, onClick: () => mutateTracks("Add track", (q) => { const list = row.kind === "video" ? q.videoTracks : q.audioTracks; list.splice(row.index + (row.kind === "video" ? 1 : 0), 0, newTrack(row.kind, list.length)); }) },
      { label: `Add ${row.kind === "video" ? "Video" : "Audio"} Track Below`, onClick: () => mutateTracks("Add track", (q) => { const list = row.kind === "video" ? q.videoTracks : q.audioTracks; list.splice(row.index + (row.kind === "video" ? 0 : 1), 0, newTrack(row.kind, list.length)); }) },
      { separator: true },
      { label: "Delete Track", disabled: (row.kind === "video" ? seq.videoTracks.length : seq.audioTracks.length) <= 1, onClick: () => {
        if (row.track.clips.length && !window.confirm(`Delete ${row.track.name} and its ${row.track.clips.length} clip(s)?`)) return;
        mutateTracks("Delete track", (q) => { const list = row.kind === "video" ? q.videoTracks : q.audioTracks; list.splice(row.index, 1); });
      } },
    ]);
  };

  const toggleTrack = (row: Row, key: "muted" | "solo" | "locked") => {
    useEditor.getState().apply(`Toggle ${key}`, (d) => {
      const q = d.sequences.find((x) => x.id === d.activeSequenceId)!;
      const t = findTrack(q, row.track.id); if (t) t.track[key] = !t.track[key];
    });
  };

  /* ---------- render ---------- */
  const viewW = areaSize.width;
  const tVisible0 = xToT(-50), tVisible1 = xToT(viewW + 50);
  const contentW = Math.max(viewW, tToX(Math.max(duration, xToT(viewW))) + scrollX + 400);

  const clipNodes: JSX.Element[] = [];
  for (const r of rows) {
    for (const c of r.track.clips) {
      if (clipEnd(c) < tVisible0 || c.start > tVisible1) continue;
      const x = tToX(c.start);
      const w = flicksToSeconds(c.duration) * pxPerSecond;
      const asset = c.type === "media" ? mediaById.get(c.mediaId) : undefined;
      clipNodes.push(
        <div key={c.id} style={{ position: "absolute", left: 0, right: 0, top: r.top, height: r.height, pointerEvents: "none" }}>
          <div style={{ pointerEvents: "auto" }}>
            <ClipView clip={c} kind={r.kind} asset={asset} x={x} width={w} height={r.height - 4} pxPerSecond={pxPerSecond}
              visibleFrom={-x} visibleTo={viewW - x} selected={selSet.has(c.id)} transitionSelected={selectedTransition === c.id}
              label={clipLabel(c, sequences)} />
          </div>
        </div>,
      );
    }
  }

  const inX = seq.inPoint !== undefined ? tToX(seq.inPoint) : null;
  const outX = seq.outPoint !== undefined ? tToX(seq.outPoint) : null;

  return (
    <div className="timeline">
      <div className="tl-toolbar">
        <select className="input" value={seq.id} onChange={(e) => useEditor.getState().apply("Switch sequence", (d) => { d.activeSequenceId = e.target.value; })} style={{ maxWidth: 180 }}>
          {sequences.map((q) => <option key={q.id} value={q.id}>{q.multicam ? "⧉ " : ""}{q.name}</option>)}
        </select>
        {parentOf(seq, sequences) && (
          <button className="btn ghost" title="Back to the sequence this one is nested in (Alt+Up)" onClick={() => run("sequence.parent")}>↑ {parentOf(seq, sequences)!.name}</button>
        )}
        <span className="sep" />
        {(["select", "razor", "ripple", "slip", "hand"] as const).map((t) => (
          <button key={t} className={`icon-btn ${tool === t ? "active" : ""}`} onClick={() => set({ tool: t })}
            title={`${t[0]!.toUpperCase()}${t.slice(1)} tool (${shortcutFor(`tool.${t}`) ?? ""})`}>
            <Icon name={t === "select" ? "cursor" : t} />
          </button>
        ))}
        <span className="sep" />
        <button className={`icon-btn ${snapping ? "active" : ""}`} title="Snapping (N)" onClick={() => run("sequence.toggleSnap")}><Icon name="magnet" /></button>
        <button className="icon-btn" title="Add marker (M)" onClick={() => run("sequence.addMarker")}><Icon name="marker" /></button>
        <button className="icon-btn" title="Split at playhead (S)" onClick={() => run("clip.split")}><Icon name="scissors" /></button>
        <button className="icon-btn" title="Add text (T)" onClick={() => run("clip.addText")}><Icon name="text" /></button>
        <button className="icon-btn" title="New 3D scene" onClick={() => run("scene.new")}><Icon name="cube" /></button>
        <span className="spacer" />
        <button className="icon-btn" title="Zoom out (-)" onClick={() => run("view.zoomOut")}><Icon name="zoomOut" /></button>
        <input type="range" min={0} max={1} step={0.001} style={{ width: 120 }} title="Zoom"
          value={Math.log(pxPerSecond / 0.5) / Math.log(20000 / 0.5)}
          onChange={(e) => {
            const pps = 0.5 * Math.pow(20000 / 0.5, Number(e.target.value));
            const center = (scrollX + viewW / 2) / pxPerSecond;
            set({ pxPerSecond: pps, scrollX: Math.max(0, center * pps - viewW / 2) });
          }} />
        <button className="icon-btn" title="Zoom in (=)" onClick={() => run("view.zoomIn")}><Icon name="zoomIn" /></button>
        <button className="icon-btn" title="Zoom to fit (Shift+Z)" onClick={() => run("view.zoomFit")}><Icon name="fit" /></button>
      </div>

      <div className="tl-main">
        <div className="tl-headers" ref={headersRef}>
          <div className="tl-ruler-spacer"><span className="muted">{rows.length} tracks</span></div>
          <div style={{ position: "absolute", top: 28, left: 0, right: 0, bottom: 0, overflow: "hidden" }}>
            <div style={{ position: "relative", height: total, transform: `translateY(${-scrollY}px)` }}>
              {rows.map((r) => (
                <div key={r.track.id} className={`track-head ${selectedTrackId === r.track.id ? "selected" : ""}`}
                  style={{ position: "absolute", top: r.top, height: r.height, left: 0, right: 0 }}
                  onPointerDown={() => set({ selectedTrackId: r.track.id })}
                  onContextMenu={(e) => trackMenu(e, r)}>
                  <span className="name" onDoubleClick={() => setRenaming(r.track.id)}>
                    {renaming === r.track.id ? (
                      <input className="input" autoFocus defaultValue={r.track.name}
                        onBlur={(e) => { const v = e.target.value.trim(); setRenaming(null); if (v && v !== r.track.name) useEditor.getState().apply("Rename track", (d) => { const q = d.sequences.find((x) => x.id === d.activeSequenceId)!; const t = findTrack(q, r.track.id); if (t) t.track.name = v; }); }}
                        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setRenaming(null); }} />
                    ) : r.track.name}
                  </span>
                  <button className={`icon-btn small ${r.track.locked ? "active" : ""}`} title="Lock track" onClick={() => toggleTrack(r, "locked")}><Icon name={r.track.locked ? "lock" : "unlock"} /></button>
                  {r.kind === "video"
                    ? <button className={`icon-btn small ${r.track.muted ? "active" : ""}`} title="Hide track" onClick={() => toggleTrack(r, "muted")}><Icon name={r.track.muted ? "eyeOff" : "eye"} /></button>
                    : <>
                      <button className={`icon-btn small ${r.track.muted ? "active" : ""}`} title="Mute track" onClick={() => toggleTrack(r, "muted")}><Icon name={r.track.muted ? "mute" : "speaker"} /></button>
                      <button className={`icon-btn small ${r.track.solo ? "active" : ""}`} title="Solo track" onClick={() => toggleTrack(r, "solo")}><Icon name="headphones" /></button>
                    </>}
                  <div className="track-resize" onPointerDown={(e) => {
                    e.stopPropagation(); (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                    drag.current = { type: "trackResize", trackId: r.track.id, startY: e.clientY, h0: r.height };
                  }} onPointerMove={onAreaPointerMove} onPointerUp={onAreaPointerUp} />
                </div>
              ))}
              <div className="tl-divider" style={{ position: "absolute", top: dividerTop, left: 0, right: 0 }} />
            </div>
          </div>
        </div>

        <div className="tl-area" ref={areaRef}>
          <div className="tl-ruler" onPointerDown={onRulerDown} onPointerMove={onRulerMove} onPointerUp={onRulerUp}
            onDoubleClick={(e) => {
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              const t = xToT(e.clientX - r.left);
              const m = seq.markers.find((mk) => Math.abs(tToX(mk.t) - (e.clientX - r.left)) < 6);
              if (m) {
                const name = window.prompt("Marker name", m.name);
                if (name !== null) useEditor.getState().apply("Rename marker", (d) => { const q = d.sequences.find((x) => x.id === d.activeSequenceId)!; const mk = q.markers.find((x) => x.id === m.id); if (mk) mk.name = name; });
              } else void t;
            }}
            onContextMenu={(e) => {
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              const m = seq.markers.find((mk) => Math.abs(tToX(mk.t) - (e.clientX - r.left)) < 6);
              showContextMenu(e, [
                { label: "Add Marker Here", onClick: () => { void seekTo(xToT(e.clientX - r.left)).then(() => run("sequence.addMarker")); } },
                { label: "Delete Marker", disabled: !m, onClick: () => { if (m) useEditor.getState().apply("Delete marker", (d) => { const q = d.sequences.find((x) => x.id === d.activeSequenceId)!; q.markers = q.markers.filter((x) => x.id !== m.id); }); } },
                { label: "Clear In/Out", onClick: () => run("sequence.clearInOut") },
              ]);
            }}>
            <Ruler seq={seq} width={viewW} pxPerSecond={pxPerSecond} scrollX={scrollX} />
          </div>

          <div className="tl-scroll" ref={scrollRef}
            onScroll={(e) => setScrollY((e.target as HTMLElement).scrollTop)}
            onPointerDown={onAreaPointerDown} onPointerMove={onAreaPointerMove} onPointerUp={onAreaPointerUp} onPointerCancel={onAreaPointerUp}
            onPointerLeave={() => setHoverX(null)}
            onContextMenu={onContextMenu}
            onDragOver={onDragOver} onDragLeave={() => setDropGhost(null)} onDrop={(e) => void onDrop(e)}
            onDoubleClick={(e) => {
              const id = (e.target as HTMLElement).closest("[data-clip-id]")?.getAttribute("data-clip-id");
              const ref = id ? findClip(seq, id) : null;
              if (ref?.clip.type === "scene3d") set({ editingSceneId: ref.clip.sceneId, workspace: "scene" });
              else if (ref?.clip.type === "media") set({ sourceMediaId: ref.clip.mediaId, monitorTab: "source" });
              else if (ref?.clip.type === "sequence") { const sid = ref.clip.sequenceId; useEditor.getState().apply("Open sequence", (d) => { d.activeSequenceId = sid; }); }
            }}
            style={{ cursor: tool === "razor" ? "crosshair" : tool === "hand" ? "grab" : "default" }}>
            <div className="tl-tracks" style={{ height: total + 60, width: contentW }}>
              {rows.map((r) => <div key={r.track.id} className={`track-lane ${r.track.locked ? "locked" : ""}`} style={{ top: r.top, height: r.height, width: contentW }} />)}
              <div className="tl-divider" style={{ position: "absolute", top: dividerTop, left: 0, width: contentW }} />
              {inX !== null || outX !== null ? <div className="inout-shade" style={{ left: inX ?? 0, width: (outX ?? contentW) - (inX ?? 0) }} /> : null}
              {clipNodes}
              {seq.markers.map((m) => { const x = tToX(m.t); return x < -2 || x > viewW + 2 ? null : <div key={m.id} className="snap-line" style={{ left: x, background: markerColor(m.color), opacity: 0.35 }} title={m.name} />; })}
              {dropGhost && <div className="drop-ghost" style={dropGhost} />}
              {marquee && <div className="marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />}
              {snapLine !== null && <div className="snap-line" style={{ left: snapLine }} />}
              {hoverX !== null && tool === "razor" && <div className="razor-line" style={{ left: hoverX }} />}
            </div>
          </div>

          <div className="playhead" style={{ left: tToX(playhead), display: tToX(playhead) < -1 || tToX(playhead) > viewW + 1 ? "none" : undefined }}>
            <div className="playhead-head" style={{ pointerEvents: "auto" }} onPointerDown={onRulerDownFromHead(onRulerDown)} />
          </div>
        </div>
      </div>

      <HScroll contentW={contentW} viewW={viewW} scrollX={scrollX} onScroll={(x) => set({ scrollX: Math.max(0, x) })} />
    </div>
  );
}

/** Dragging the playhead head behaves like scrubbing the ruler. */
function onRulerDownFromHead(handler: (e: React.PointerEvent) => void) {
  return (e: React.PointerEvent) => {
    const ruler = (e.currentTarget as HTMLElement).closest(".tl-area")?.querySelector(".tl-ruler") as HTMLElement | null;
    if (!ruler) return;
    e.stopPropagation();
    const fake = { ...e, currentTarget: ruler, clientX: e.clientX, pointerId: e.pointerId } as unknown as React.PointerEvent;
    ruler.setPointerCapture(e.pointerId);
    handler(fake);
  };
}

function HScroll({ contentW, viewW, scrollX, onScroll }: { contentW: number; viewW: number; scrollX: number; onScroll: (x: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ x: number; s: number } | null>(null);
  const trackW = (ref.current?.clientWidth ?? viewW) || 1;
  const thumbW = Math.max(24, (viewW / Math.max(contentW, 1)) * trackW);
  const left = (scrollX / Math.max(contentW - viewW, 1)) * (trackW - thumbW);
  return (
    <div className="tl-hscroll" ref={ref} style={{ marginLeft: "var(--hdr-w, 168px)" }}
      onPointerDown={(e) => {
        if (e.target !== e.currentTarget) return;
        const r = e.currentTarget.getBoundingClientRect();
        onScroll(((e.clientX - r.left - thumbW / 2) / (trackW - thumbW)) * (contentW - viewW));
      }}>
      <div className="thumb" style={{ left: Math.max(0, Math.min(trackW - thumbW, left)), width: thumbW }}
        onPointerDown={(e) => { (e.target as HTMLElement).setPointerCapture(e.pointerId); dragRef.current = { x: e.clientX, s: scrollX }; }}
        onPointerMove={(e) => { const d = dragRef.current; if (!d) return; onScroll(d.s + ((e.clientX - d.x) / (trackW - thumbW)) * (contentW - viewW)); }}
        onPointerUp={() => { dragRef.current = null; }} />
    </div>
  );
}

function clipLabel(c: Clip, sequences: Sequence[]): string {
  if (c.type === "text") return `T  ${c.text.split("\n")[0]}`;
  if (c.type === "scene3d") return `3D  ${c.name}`;
  if (c.type === "sequence") {
    const n = sequences.find((q) => q.id === c.sequenceId);
    if (c.angle !== undefined && c.stream === "video") return `⧉ ${c.angle + 1}  ${n?.videoTracks[c.angle]?.name || `Camera ${c.angle + 1}`}`;
    return `⧉  ${n?.name ?? c.name}`;
  }
  return c.name;
}

/** The sequence this one is nested in, if any. */
function parentOf(seq: Sequence, sequences: Sequence[]): Sequence | undefined {
  return sequences.find((q) => q.id !== seq.id && [...q.videoTracks, ...q.audioTracks].some((t) => t.clips.some((c) => c.type === "sequence" && c.sequenceId === seq.id)));
}

/** Context-menu entries to switch a multicam clip's camera. */
function multicamItems(c: import("@apex/contract").SequenceClip, sequences: Sequence[]) {
  const n = sequences.find((q) => q.id === c.sequenceId);
  if (!n?.multicam || c.stream !== "video") return [];
  return n.videoTracks.slice(0, 9).map((t, i) => ({
    label: `${c.angle === i ? "● " : ""}Camera ${i + 1}: ${t.name || `Camera ${i + 1}`}`,
    onClick: () => useEditor.getState().apply("Switch angle", (d) => { for (const q of d.sequences) for (const tr of q.videoTracks) for (const x of tr.clips) if (x.id === c.id && x.type === "sequence") x.angle = i; }),
  }));
}

