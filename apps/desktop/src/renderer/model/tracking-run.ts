/**
 * Runs the point tracker over a clip's footage, frame by frame, using exact
 * source frames from the engine. Live results go to a small store (the monitor
 * overlay draws them as they arrive); the samples are written to the project
 * as one undoable edit when the run stops.
 */
import { create } from "zustand";
import type { Flicks, MediaClip, MotionTrackSample, Vec2 } from "@apex/contract";
import { clipSourceTime, frameDuration } from "@apex/contract";
import { engine } from "../engine";
import { useEditor, activeSequence } from "../state/store";
import { findClip } from "./edit";
import { grayFromRgba, PointTracker, type Gray } from "./tracker";
import { displayedSize, mergeSamples, nearestSample, trackPositionAt } from "./tracking";

export interface TrackRun {
  clipId: string;
  trackId: string;
  dir: 1 | -1;
  done: number;
  total: number;
  score: number;
  samples: MotionTrackSample[];
}

interface TrackingState {
  /** Selected track per clip. */
  active: Record<string, string>;
  run: TrackRun | null;
  setActive: (clipId: string, trackId: string | null) => void;
}

export const useTracking = create<TrackingState>()((set) => ({
  active: {},
  run: null,
  setActive: (clipId, trackId) => set((s) => {
    const active = { ...s.active };
    if (trackId) active[clipId] = trackId; else delete active[clipId];
    return { active };
  }),
}));

let cancelRequested = false;
export const stopTracking = () => { cancelRequested = true; };

/** Working resolution: enough detail for sub-pixel accuracy, small enough for ~10 ms per frame. */
const MAX_HEIGHT = 1080;

async function grayFrame(mediaId: string, sourceTime: Flicks, canvas: { c: OffscreenCanvas | null }): Promise<Gray> {
  const bmp = await engine.getSourceFrame(mediaId, sourceTime, { maxHeight: MAX_HEIGHT });
  try {
    if (!canvas.c || canvas.c.width !== bmp.width || canvas.c.height !== bmp.height) canvas.c = new OffscreenCanvas(bmp.width, bmp.height);
    const g = canvas.c.getContext("2d", { willReadFrequently: true });
    if (!g) throw new Error("No 2D canvas");
    g.drawImage(bmp, 0, 0);
    const px = g.getImageData(0, 0, bmp.width, bmp.height).data;
    return grayFromRgba(px, bmp.width, bmp.height);
  } finally {
    bmp.close();
  }
}

/**
 * Track forward (dir 1) or backward (dir -1) from the playhead until the clip
 * ends, the point is lost or the user stops. Returns a message for a toast.
 */
export async function runTracking(clipId: string, trackId: string, dir: 1 | -1): Promise<{ kind: "success" | "warning" | "error"; message: string } | null> {
  if (useTracking.getState().run) return null;
  const ed = useEditor.getState();
  const seq = activeSequence(ed);
  const clip = findClip(seq, clipId)?.clip as MediaClip | undefined;
  const track = clip?.type === "media" ? clip.motionTracks?.find((t) => t.id === trackId) : undefined;
  const asset = clip?.type === "media" ? ed.project.media.find((m) => m.id === clip.mediaId) : undefined;
  if (!clip || !track || !asset) return { kind: "error", message: "Select a video clip with a track first." };
  const size = displayedSize(asset);
  if (asset.kind !== "video" || !size) return { kind: "error", message: "Tracking needs a video clip." };
  const fd = frameDuration(seq.settings.fps), tol = fd / 2;
  // Frame-aligned clip-local start time.
  const local0 = Math.max(0, Math.min(clip.duration - fd, Math.round((ed.playhead - clip.start) / fd) * fd));
  const startP: Vec2 | null = track.samples.find((s) => Math.abs(s.t - local0) <= tol)?.p ?? trackPositionAt(track, local0) ?? nearestSample(track, local0)?.p ?? null;
  if (!startP) return { kind: "error", message: "Place the track point on the monitor first." };
  const times: Flicks[] = [];
  for (let t = local0 + dir * fd; dir > 0 ? t < clip.duration : t >= 0; t += dir * fd) times.push(t);
  if (!times.length) return { kind: "warning", message: dir > 0 ? "The playhead is at the end of the clip." : "The playhead is at the start of the clip." };

  cancelRequested = false;
  const run: TrackRun = { clipId, trackId, dir, done: 0, total: times.length, score: 1, samples: [{ t: local0, p: startP, score: 1 }] };
  useTracking.setState({ run: { ...run } });
  const canvas = { c: null as OffscreenCanvas | null };
  let outcome: { kind: "success" | "warning" | "error"; message: string };
  try {
    const first = await grayFrame(clip.mediaId, clipSourceTime(clip, clip.start + local0), canvas);
    const W = first.w, H = first.h;
    const tracker = new PointTracker(first, [startP[0] * W, startP[1] * H], {
      pattern: [track.pattern[0] * W, track.pattern[1] * H],
      search: [track.search[0] * W, track.search[1] * H],
    });
    if (tracker.featureless) {
      outcome = { kind: "warning", message: "The pattern box has almost no detail. Move it onto a corner, edge or texture that stands out." };
    } else {
      outcome = { kind: "success", message: "" };
      let lastUi = 0;
      for (const t of times) {
        if (cancelRequested) { outcome = { kind: "success", message: `Stopped after ${run.done} frames.` }; break; }
        const g = await grayFrame(clip.mediaId, clipSourceTime(clip, clip.start + t), canvas);
        if (g.w !== W || g.h !== H) throw new Error("The footage changed size while tracking");
        const r = tracker.step(g);
        run.done++;
        run.score = r.score;
        if (r.lost) { outcome = { kind: "warning", message: `Lost the point after ${run.done - 1} frames (match ${Math.round(r.score * 100)}%). Move the box back onto it and track again.` }; break; }
        run.samples.push({ t, p: [r.x / W, r.y / H], score: r.score });
        const now = performance.now();
        if (now - lastUi > 120) {
          lastUi = now;
          useTracking.setState({ run: { ...run, samples: [...run.samples] } });
          useEditor.getState().set({ playhead: clip.start + t });
          void engine.seek(clip.start + t).catch(() => undefined);
        }
      }
      if (!outcome.message) outcome = { kind: "success", message: `Tracked ${run.samples.length - 1} frames.` };
    }
  } catch (e) {
    outcome = { kind: "error", message: `Tracking failed: ${e instanceof Error ? e.message : String(e)}` };
  }
  // Commit what was tracked as one undo step.
  const samples = run.samples;
  if (samples.length > 1) {
    useEditor.getState().apply("Track motion", (d) => {
      const q = d.sequences.find((x) => x.id === d.activeSequenceId);
      const c = q ? findClip(q, clipId)?.clip : undefined;
      const tr = c?.type === "media" ? c.motionTracks?.find((x) => x.id === trackId) : undefined;
      if (tr) mergeSamples(tr, samples, tol);
    });
    const last = samples[samples.length - 1]!;
    useEditor.getState().set({ playhead: clip.start + last.t });
    void engine.seek(clip.start + last.t).catch(() => undefined);
  }
  useTracking.setState({ run: null });
  return outcome;
}
