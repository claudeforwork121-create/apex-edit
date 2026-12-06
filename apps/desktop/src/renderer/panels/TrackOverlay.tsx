/**
 * On-monitor motion tracker for the selected clip: the pattern box (drag it onto
 * the feature), the search box around it, and the tracked path. Dragging sets
 * the track point at the playhead's frame.
 */
import { useRef } from "react";
import type { MediaClip, Vec2 } from "@apex/contract";
import { frameDuration } from "@apex/contract";
import { useEditor, activeSequence } from "../state/store";
import { findClip } from "../model/edit";
import { layerBox, layerMap, mergeSamples, nearestSample, trackPositionAt } from "../model/tracking";
import { useTracking } from "../model/tracking-run";

interface Frame { fx: number; fy: number; fw: number; fh: number; seqW: number; seqH: number }

export function TrackOverlay({ frame }: { frame: Frame }) {
  const sel = useEditor((s) => (s.selectedClips.length === 1 ? s.selectedClips[0] : null));
  const playhead = useEditor((s) => s.playhead);
  const project = useEditor((s) => s.project);
  const active = useTracking((s) => s.active);
  const run = useTracking((s) => s.run);
  const drag = useRef<{ start: Vec2; orig: Vec2; t: number } | null>(null);
  if (!sel) return null;
  const seq = activeSequence(useEditor.getState());
  const ref = findClip(seq, sel);
  const clip = ref?.clip as MediaClip | undefined;
  if (!clip || clip.type !== "media" || ref?.kind !== "video" || !clip.motionTracks?.length) return null;
  if (playhead < clip.start || playhead >= clip.start + clip.duration) return null;
  const track = clip.motionTracks.find((t) => t.id === active[clip.id]) ?? clip.motionTracks[0]!;
  const fd = frameDuration(seq.settings.fps), tol = fd / 2;
  const local = Math.round((playhead - clip.start) / fd) * fd;
  const live = run && run.clipId === clip.id && run.trackId === track.id ? run : null;
  const samples = live ? [...track.samples.filter((s) => !live.samples.some((l) => Math.abs(l.t - s.t) <= tol)), ...live.samples].sort((a, b) => a.t - b.t) : track.samples;
  const view = { ...track, samples };
  const exact = samples.find((s) => Math.abs(s.t - local) <= tol);
  const p: Vec2 | null = exact?.p ?? trackPositionAt(view, local) ?? nearestSample(view, local)?.p ?? null;
  if (!p) return null;
  const box = layerBox(clip, project, frame.seqW, frame.seqH);
  const k = frame.fw / frame.seqW;
  const m = layerMap(clip, box, playhead - clip.start, frame.seqW, frame.seqH);
  const toScreen = (u: Vec2): Vec2 => { const q = m.toSeq(u); return [frame.fx + q[0] * k, frame.fy + q[1] * k]; };
  const toUv = (s: Vec2): Vec2 => m.toUv([(s[0] - frame.fx) / k, (s[1] - frame.fy) / k]);
  const rect = (c: Vec2, size: Vec2) => {
    const hx = size[0] / 2, hy = size[1] / 2;
    return [[c[0] - hx, c[1] - hy], [c[0] + hx, c[1] - hy], [c[0] + hx, c[1] + hy], [c[0] - hx, c[1] + hy]].map((u) => toScreen(u as Vec2).join(",")).join(" ");
  };
  // Path: the stretch around the playhead (±2 s), so long tracks stay readable.
  const span = 2 * 705_600_000;
  const path = samples.filter((s) => Math.abs(s.t - local) <= span).map((s) => toScreen(s.p).join(",")).join(" ");
  const c = toScreen(p);
  const state = exact ? (exact.score >= 0.8 ? "good" : "weak") : "none";

  const onDown = (e: React.PointerEvent) => {
    if (run) return;
    e.stopPropagation(); e.preventDefault();
    (e.target as Element).setPointerCapture(e.pointerId);
    useEditor.getState().beginGesture();
    const r = ((e.currentTarget as SVGGraphicsElement).ownerSVGElement as Element).getBoundingClientRect();
    drag.current = { start: toUv([e.clientX - r.left, e.clientY - r.top]), orig: p, t: local };
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current; if (!d) return;
    const r = (e.currentTarget as Element).getBoundingClientRect();
    const u = toUv([e.clientX - r.left, e.clientY - r.top]);
    const np: Vec2 = [Math.min(1, Math.max(0, d.orig[0] + u[0] - d.start[0])), Math.min(1, Math.max(0, d.orig[1] + u[1] - d.start[1]))];
    useEditor.getState().applyTransient((dr) => {
      const q = dr.sequences.find((x) => x.id === dr.activeSequenceId);
      const cc = q ? findClip(q, clip.id)?.clip : undefined;
      const tr = cc?.type === "media" ? cc.motionTracks?.find((x) => x.id === track.id) : undefined;
      if (tr) mergeSamples(tr, [{ t: d.t, p: np, score: 1 }], tol);
    });
  };
  const onUp = () => { if (drag.current) { drag.current = null; useEditor.getState().commitGesture("Move track point"); } };

  return (
    <svg className="track-overlay" width="100%" height="100%" onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
      {path && <polyline points={path} className="track-path" />}
      <polygon points={rect(p, track.search)} className="track-search" />
      <polygon points={rect(p, track.pattern)} className={`track-pattern ${state}`} onPointerDown={onDown} data-testid="track-pattern" />
      <path d={`M${c[0] - 5},${c[1]}h10M${c[0]},${c[1] - 5}v10`} className="track-cross" />
    </svg>
  );
}
