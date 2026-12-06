/**
 * Nested sequences and multicam editing: nest a selection into its own sequence,
 * build a multicam sequence (one camera per video track) from several clips, and
 * cut between camera angles at the playhead.
 */
import type { Clip, Flicks, Id, MediaClip, Project, Sequence, SequenceClip, Track } from "@apex/contract";
import { current, isDraft } from "immer";
import { newId, newSequence, newTrack, defaultTransform, defaultAudio } from "./factory";
import { allTracks, clipEnd, placeClip, splitClipAt } from "./edit";

/** A linked picture + sound pair showing `nested` (either part is left out if the sequence has none). */
export function sequenceClips(nested: Sequence, start: Flicks, duration: Flicks, sourceIn: Flicks, angle?: number): { video?: SequenceClip; audio?: SequenceClip } {
  const hasVideo = nested.videoTracks.some((t) => t.clips.length);
  const hasAudio = nested.audioTracks.some((t) => t.clips.length);
  const link = hasVideo && hasAudio ? newId() : undefined;
  const base = { type: "sequence" as const, name: nested.name, start, duration, enabled: true, effects: [], sequenceId: nested.id, sourceIn, ...(link ? { linkGroup: link } : {}) };
  return {
    ...(hasVideo ? { video: { ...base, id: newId(), stream: "video" as const, transform: defaultTransform(), ...(angle !== undefined ? { angle } : {}) } } : {}),
    ...(hasAudio ? { audio: { ...base, id: newId(), stream: "audio" as const, audio: defaultAudio() } } : {}),
  };
}

/** Deep copy that also works on immer drafts. */
const copy = <T,>(x: T): T => structuredClone(isDraft(x) ? current(x) : x);

interface Picked { clip: Clip; kind: "video" | "audio"; index: number }

function pick(seq: Sequence, ids: Set<Id>): Picked[] {
  const out: Picked[] = [];
  seq.videoTracks.forEach((t, index) => t.clips.forEach((clip) => { if (ids.has(clip.id)) out.push({ clip, kind: "video", index }); }));
  seq.audioTracks.forEach((t, index) => t.clips.forEach((clip) => { if (ids.has(clip.id)) out.push({ clip, kind: "audio", index }); }));
  return out;
}

function removeAll(seq: Sequence, ids: Set<Id>) {
  for (const t of allTracks(seq)) t.clips = t.clips.filter((c) => !ids.has(c.id));
}

function trackFor(seq: Sequence, kind: "video" | "audio", index: number): Track {
  const list = kind === "video" ? seq.videoTracks : seq.audioTracks;
  while (list.length <= index) list.push(newTrack(kind, list.length));
  return list[index]!;
}

/**
 * Move the selected clips into a new sequence (same tracks, starting at 0) and put one
 * nested clip pair in their place. Returns the new sequence id, or null if nothing moved.
 */
export function nestClips(project: Project, seqId: Id, ids: Set<Id>, name?: string): Id | null {
  const seq = project.sequences.find((s) => s.id === seqId);
  if (!seq) return null;
  const picked = pick(seq, ids).filter((p) => !(seq[p.kind === "video" ? "videoTracks" : "audioTracks"][p.index]!.locked));
  if (!picked.length) return null;
  const t0 = Math.min(...picked.map((p) => p.clip.start)), t1 = Math.max(...picked.map((p) => clipEnd(p.clip)));
  const nested = newSequence(name ?? `Nested ${project.sequences.length}`, { ...seq.settings });
  nested.videoTracks = []; nested.audioTracks = [];
  for (const p of picked) {
    const src = (p.kind === "video" ? seq.videoTracks : seq.audioTracks)[p.index]!;
    const t = trackFor(nested, p.kind, p.index);
    t.name = src.name;
    t.clips.push({ ...copy(p.clip), start: p.clip.start - t0 });
  }
  if (!nested.videoTracks.length) nested.videoTracks.push(newTrack("video", 0));
  if (!nested.audioTracks.length) nested.audioTracks.push(newTrack("audio", 0));
  for (const t of allTracks(nested)) t.clips.sort((a, b) => a.start - b.start);
  removeAll(seq, new Set(picked.map((p) => p.clip.id)));
  project.sequences.push(nested);
  const pair = sequenceClips(nested, t0, t1 - t0, 0);
  const vIdx = Math.min(...picked.filter((p) => p.kind === "video").map((p) => p.index), Infinity);
  const aIdx = Math.min(...picked.filter((p) => p.kind === "audio").map((p) => p.index), Infinity);
  if (pair.video) placeClip(trackFor(seq, "video", Number.isFinite(vIdx) ? vIdx : 0), pair.video);
  if (pair.audio) placeClip(trackFor(seq, "audio", Number.isFinite(aIdx) ? aIdx : 0), pair.audio);
  return nested.id;
}

/**
 * Build a multicam sequence from the selected video clips (each with its linked sound):
 * one camera per video track. `offsets` (seconds, per video clip id) line the cameras up
 * (from audio sync); without them the clips keep their relative timeline positions.
 * The selection is replaced by a multicam clip showing angle 1. Returns the new sequence id.
 */
export function createMulticam(project: Project, seqId: Id, ids: Set<Id>, offsets?: Map<Id, number>, name?: string): Id | null {
  const seq = project.sequences.find((s) => s.id === seqId);
  if (!seq) return null;
  const picked = pick(seq, ids);
  const cams = picked.filter((p): p is Picked & { clip: MediaClip } => p.kind === "video" && p.clip.type === "media").sort((a, b) => a.index - b.index || a.clip.start - b.clip.start);
  if (cams.length < 2) return null;
  const F = 705_600_000;
  const t0 = Math.min(...picked.map((p) => p.clip.start));
  // Position of each camera inside the multicam sequence.
  const pos = cams.map((c) => (offsets?.has(c.clip.id) ? offsets.get(c.clip.id)! * F : c.clip.start - t0));
  const base = Math.min(...pos);
  const mc = newSequence(name ?? `Multicam ${project.sequences.filter((s) => s.multicam).length + 1}`, { ...seq.settings });
  mc.multicam = true;
  mc.videoTracks = []; mc.audioTracks = [];
  const used = new Set<Id>();
  cams.forEach((c, i) => {
    const at = Math.round(pos[i]! - base);
    const v = trackFor(mc, "video", i);
    v.name = c.clip.name || `Camera ${i + 1}`;
    v.clips.push({ ...copy(c.clip), start: at, linkGroup: undefined } as MediaClip);
    used.add(c.clip.id);
    const sound = c.clip.linkGroup ? picked.find((p) => p.kind === "audio" && p.clip.linkGroup === c.clip.linkGroup) : undefined;
    if (sound) {
      const a = trackFor(mc, "audio", mc.audioTracks.length);
      a.name = `${v.name} audio`;
      a.muted = mc.audioTracks.length > 1; // keep the first camera's sound; others can be unmuted inside
      a.clips.push({ ...copy(sound.clip), start: at + (sound.clip.start - c.clip.start), linkGroup: undefined });
      used.add(sound.clip.id);
    }
  });
  if (!mc.audioTracks.length) mc.audioTracks.push(newTrack("audio", 0));
  const end = Math.max(...allTracks(mc).flatMap((t) => t.clips.map(clipEnd)));
  removeAll(seq, used);
  project.sequences.push(mc);
  const pair = sequenceClips(mc, t0, end, 0, 0);
  const vIdx = Math.min(...cams.map((c) => c.index));
  if (pair.video) placeClip(trackFor(seq, "video", vIdx), pair.video);
  if (pair.audio) placeClip(trackFor(seq, "audio", 0), pair.audio);
  return mc.id;
}

/** The multicam clip under time t (topmost video track), if any. */
export function multicamAt(project: Project, seq: Sequence, t: Flicks): { clip: SequenceClip; track: Track; angles: string[] } | null {
  for (let i = seq.videoTracks.length - 1; i >= 0; i--) {
    const track = seq.videoTracks[i]!;
    const clip = track.clips.find((c) => c.start <= t && t < clipEnd(c));
    if (!clip) continue;
    if (clip.type === "sequence" && clip.angle !== undefined) {
      const mc = project.sequences.find((s) => s.id === clip.sequenceId);
      return mc ? { clip, track, angles: mc.videoTracks.map((v, k) => v.name || `Camera ${k + 1}`) } : null;
    }
    if (clip.enabled) return null; // something else covers it
  }
  return null;
}

/**
 * Cut to `angle` at t: splits the multicam picture there (the sound stays one clip)
 * and shows the angle from t on. At the clip's first frame it just switches the angle.
 * Returns what happened, or null when there is no multicam clip at t or no such angle.
 */
export function cutToAngle(project: Project, seqId: Id, t: Flicks, angle: number, frame: Flicks): "cut" | "switched" | "same" | null {
  const seq = project.sequences.find((s) => s.id === seqId);
  if (!seq) return null;
  const hit = multicamAt(project, seq, t);
  if (!hit || hit.track.locked || angle < 0 || angle >= hit.angles.length) return null;
  if (hit.clip.angle === angle) return "same";
  if (t - hit.clip.start < frame) { hit.clip.angle = angle; return "switched"; }
  const right = splitClipAt(hit.track, hit.clip, t);
  if (!right || right.type !== "sequence") return null;
  right.angle = angle;
  // Cuts stay linked to the camera sound, so moving the multicam edit moves it all together.
  if (hit.clip.linkGroup) right.linkGroup = hit.clip.linkGroup;
  return "cut";
}
