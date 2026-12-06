/**
 * Inspector section for motion tracking on a video clip: add tracks, track
 * forward/backward from the playhead, and apply a track to another clip's
 * position, a mask, or as stabilisation.
 */
import { useMemo, useState } from "react";
import { produce } from "immer";
import type { MediaClip, Project, Vec2 } from "@apex/contract";
import { frameDuration } from "@apex/contract";
import { useEditor, activeSequence } from "../../state/store";
import { findClip } from "../../model/edit";
import { applyTrack, clearSamples, displayedSize, newMotionTrack, parseTargetKey, targetKey, trackPositionAt, trackTargets } from "../../model/tracking";
import { runTracking, stopTracking, useTracking } from "../../model/tracking-run";
import { Icon } from "../../ui/icons";
import { Section, Row } from "./props";

const trackIn = (p: Project, clipId: string, trackId: string) => {
  const q = p.sequences.find((x) => x.id === p.activeSequenceId);
  const c = q ? findClip(q, clipId)?.clip : undefined;
  return c?.type === "media" ? c.motionTracks?.find((t) => t.id === trackId) : undefined;
};

export function TrackingSection({ clip }: { clip: MediaClip }) {
  const asset = useEditor((s) => s.project.media.find((m) => m.id === clip.mediaId));
  const seq = useEditor(activeSequence);
  const playhead = useEditor((s) => s.playhead);
  const activeId = useTracking((s) => s.active[clip.id]);
  const run = useTracking((s) => s.run);
  const [targetSel, setTargetSel] = useState("");
  const [smooth, setSmooth] = useState(0);
  const targets = useMemo(() => trackTargets(seq, clip.id), [seq, clip.id]);
  if (asset?.kind !== "video") return null;
  const tracks = clip.motionTracks ?? [];
  const track = tracks.find((t) => t.id === activeId) ?? tracks[0];
  const fd = frameDuration(seq.settings.fps);
  const local = Math.max(0, Math.min(clip.duration - fd, Math.round((playhead - clip.start) / fd) * fd));
  const outside = playhead < clip.start || playhead >= clip.start + clip.duration;
  const busy = !!run;
  const mine = run?.clipId === clip.id ? run : null;
  const size = displayedSize(asset) ?? [16, 9];
  const aspect = size[0] / size[1];
  const toast = useEditor.getState().toast;

  const add = () => {
    const name = `Track ${tracks.length + 1}`;
    const t = newMotionTrack(name, { t: local, p: [0.5, 0.5] }, aspect);
    useEditor.getState().apply("Add track point", (d) => {
      const q = d.sequences.find((x) => x.id === d.activeSequenceId);
      const c = q ? findClip(q, clip.id)?.clip : undefined;
      if (c?.type === "media") (c.motionTracks ??= []).push(t);
    });
    useTracking.getState().setActive(clip.id, t.id);
  };
  const go = async (dir: 1 | -1) => {
    if (!track) return;
    const r = await runTracking(clip.id, track.id, dir);
    if (r?.message) toast(r.kind, r.message);
  };
  const editTrack = (label: string, fn: (t: NonNullable<ReturnType<typeof trackIn>>) => void) => {
    if (!track) return;
    useEditor.getState().apply(label, (d) => { const t = trackIn(d, clip.id, track.id); if (t) fn(t); });
  };
  const remove = () => {
    if (!track) return;
    useEditor.getState().apply("Delete track", (d) => {
      const q = d.sequences.find((x) => x.id === d.activeSequenceId);
      const c = q ? findClip(q, clip.id)?.clip : undefined;
      if (c?.type === "media" && c.motionTracks) {
        c.motionTracks = c.motionTracks.filter((t) => t.id !== track.id);
        if (!c.motionTracks.length) delete c.motionTracks;
      }
    });
    useTracking.getState().setActive(clip.id, null);
  };
  const setSize = (key: "pattern" | "search", heightFrac: number) => editTrack(key === "pattern" ? "Pattern size" : "Search size", (t) => {
    const v: Vec2 = [heightFrac / aspect, heightFrac];
    t[key] = v;
    // Keep the search box at least a little larger than the pattern.
    if (key === "pattern" && t.search[1] < heightFrac * 1.5) t.search = [(heightFrac * 1.5) / aspect, heightFrac * 1.5];
    if (key === "search" && t.pattern[1] > heightFrac / 1.5) t.pattern = [heightFrac / 1.5 / aspect, heightFrac / 1.5];
  });
  const target = parseTargetKey(targetSel) ?? targets[1]?.target ?? targets[0]?.target ?? null;
  const apply = () => {
    if (!track || !target) return;
    const write = (d: Project): number | string => {
      const q = d.sequences.find((x) => x.id === d.activeSequenceId);
      return q ? applyTrack(d, q, clip.id, track.id, target, { refT: local, smooth, tolerance: fd / 2 }) : "No active sequence.";
    };
    // Dry run first, so a refusal leaves no empty undo step.
    let result = "" as number | string;
    produce(useEditor.getState().project, (d) => { result = write(d); });
    if (typeof result === "string") { toast("warning", result); return; }
    useEditor.getState().apply("Apply track", (d) => { write(d); });
    toast("success", `Wrote ${result} keyframes.`);
  };

  const covered = track && track.samples.length > 1 ? track.samples : null;
  const here = track ? trackPositionAt(track, local) : null;

  return (
    <Section key={tracks.length ? "tracks" : "empty"} title={`Tracking${tracks.length ? ` (${tracks.length})` : ""}`} defaultOpen={tracks.length > 0}
      right={<button className="icon-btn small" title="Add a track point" disabled={busy} onClick={add} data-testid="add-track"><Icon name="plus" /></button>}>
      {!track ? (
        <div className="muted">Follow a point in the footage, then make a title, a graphic or a mask move with it, or stabilise the shot. Click + to add a track point, drag its box onto a detail that stands out, then track forward.</div>
      ) : (
        <>
          <Row label="Track">
            <select className="input" style={{ flex: 1 }} value={track.id} disabled={busy} onChange={(e) => useTracking.getState().setActive(clip.id, e.target.value)}>
              {tracks.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
            <button className="icon-btn small" title="Delete this track" disabled={busy} onClick={remove}><Icon name="trash" /></button>
          </Row>
          <Row label="Pattern">
            <input className="input" type="number" min={1} max={50} step={0.5} style={{ width: 64 }} disabled={busy} value={+(track.pattern[1] * 100).toFixed(1)}
              onChange={(e) => { const v = Number(e.target.value); if (v > 0) setSize("pattern", Math.min(0.5, v / 100)); }} /> % of height
          </Row>
          <Row label="Search">
            <input className="input" type="number" min={2} max={90} step={0.5} style={{ width: 64 }} disabled={busy} value={+(track.search[1] * 100).toFixed(1)}
              onChange={(e) => { const v = Number(e.target.value); if (v > 0) setSize("search", Math.min(0.9, v / 100)); }} /> % of height
          </Row>
          <div className="track-buttons">
            {mine ? (
              <>
                <button className="btn" onClick={stopTracking} data-testid="track-stop"><Icon name="pause" /> Stop</button>
                <div className="track-progress"><div style={{ width: `${(mine.done / Math.max(1, mine.total)) * 100}%` }} /></div>
                <span className="muted">{mine.done}/{mine.total} · {Math.round(mine.score * 100)}%</span>
              </>
            ) : (
              <>
                <button className="btn" disabled={busy || outside} title="Track backward from the playhead" onClick={() => void go(-1)} data-testid="track-back"><span style={{ display: "inline-flex", transform: "scaleX(-1)" }}><Icon name="play" /></span> Track back</button>
                <button className="btn primary" disabled={busy || outside} title="Track forward from the playhead" onClick={() => void go(1)} data-testid="track-forward">Track forward <Icon name="play" /></button>
              </>
            )}
          </div>
          {!mine && (
            <Row label="Clear">
              <button className="btn" disabled={busy || outside} onClick={() => editTrack("Clear track ahead", (t) => clearSamples(t, local, 1, fd / 2))}>After playhead</button>
              <button className="btn" disabled={busy || outside} onClick={() => editTrack("Clear track behind", (t) => clearSamples(t, local, -1, fd / 2))}>Before</button>
            </Row>
          )}
          <div className="muted" style={{ margin: "4px 0 8px" }}>
            {covered ? `${covered.length} frames tracked${here ? "" : " (not at the playhead)"}.` : "Drag the box onto the feature, then track."}
            {outside ? " Move the playhead over this clip to track." : ""}
          </div>
          <Row label="Apply to">
            <select className="input" style={{ flex: 1, minWidth: 0 }} value={target ? targetKey(target) : ""} onChange={(e) => setTargetSel(e.target.value)} data-testid="track-target">
              {targets.map((t) => <option key={targetKey(t.target)} value={targetKey(t.target)}>{t.label}</option>)}
            </select>
          </Row>
          <Row label="Smoothing">
            <input className="input" type="number" min={0} max={30} step={1} style={{ width: 64 }} value={smooth} onChange={(e) => setSmooth(Math.max(0, Math.min(30, Math.round(Number(e.target.value) || 0))))} /> frames
          </Row>
          <button className="btn primary" style={{ marginTop: 6 }} disabled={busy || !covered || !target} onClick={apply} data-testid="track-apply">Apply track</button>
          <div className="muted" style={{ marginTop: 4 }}>The target keeps where it is at the playhead and follows the point from there.</div>
        </>
      )}
    </Section>
  );
}
