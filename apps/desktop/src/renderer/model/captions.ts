/**
 * Captions: word timings → short caption groups → styled text clips on a
 * "Captions" video track. SRT import/export. Everything stays ordinary text
 * clips, so wording, colour and timing can be edited afterwards.
 */
import type { Color, Flicks, Sequence, TextClip } from "@apex/contract";
import { secondsToFlicks, flicksToSeconds, constant } from "@apex/contract";
import { hexToColor } from "../ui/common";
import { newTextClip, newTrack } from "./factory";

export interface Word { text: string; start: number; end: number; speaker?: number }
export interface Cue { start: number; end: number; text: string; speaker?: number }

export interface CaptionStyle {
  id: string;
  label: string;
  /** Font size as a fraction of frame height. */
  size: number;
  weight: number;
  family: string;
  upper: boolean;
  /** Outline width as a fraction of font size. */
  outline: number;
  /** Vertical position as a fraction of frame height from the centre (+ is lower). */
  y: number;
  maxWords: number;
  maxChars: number;
  /** Pop-in: scale from this factor to 1 over ~80 ms. */
  pop: number;
  shadow: boolean;
}

export const CAPTION_STYLES: CaptionStyle[] = [
  { id: "punch", label: "Punch (word groups, bold outline)", size: 0.072, weight: 900, family: "Inter", upper: false, outline: 0.14, y: 0.3, maxWords: 3, maxChars: 18, pop: 1.12, shadow: true },
  { id: "punch-caps", label: "Punch, upper case", size: 0.07, weight: 900, family: "Inter", upper: true, outline: 0.14, y: 0.3, maxWords: 3, maxChars: 16, pop: 1.12, shadow: true },
  { id: "single", label: "One word at a time", size: 0.085, weight: 900, family: "Inter", upper: false, outline: 0.14, y: 0.28, maxWords: 1, maxChars: 14, pop: 1.18, shadow: true },
  { id: "subtitle", label: "Classic subtitles", size: 0.045, weight: 600, family: "Inter", upper: false, outline: 0.1, y: 0.4, maxWords: 12, maxChars: 42, pop: 1, shadow: true },
];

/** Speaker colours from the reference videos: white, yellow, cyan, magenta, red, green. */
export const SPEAKER_COLORS: Color[] = ["#ffffff", "#ffd400", "#29e3ff", "#ff3ec8", "#ff3b30", "#7dff5a"].map((h) => hexToColor(h));

/** Split words into caption groups: break on punctuation, pauses, speaker changes, word and character limits. */
export function groupWords(words: Word[], style: Pick<CaptionStyle, "maxWords" | "maxChars">, pauseS = 0.45): Cue[] {
  const cues: Cue[] = [];
  let cur: Word[] = [];
  const flush = () => {
    if (!cur.length) return;
    cues.push({ start: cur[0]!.start, end: cur[cur.length - 1]!.end, text: cur.map((w) => w.text.trim()).join(" ").replace(/\s+([,.!?;:])/g, "$1"), speaker: cur[0]!.speaker });
    cur = [];
  };
  for (const w of words) {
    const t = w.text.trim();
    if (!t) continue;
    const prev = cur[cur.length - 1];
    const chars = cur.reduce((n, x) => n + x.text.trim().length + 1, 0) + t.length;
    if (prev && (w.start - prev.end > pauseS || w.speaker !== prev.speaker || cur.length >= style.maxWords || chars > style.maxChars)) flush();
    cur.push({ ...w, text: t });
    if (/[.!?]$/.test(t) || (/[,;:]$/.test(t) && style.maxWords > 1 && cur.length >= 2)) flush();
  }
  flush();
  // Close tiny gaps so captions don't flicker between groups.
  for (let i = 0; i + 1 < cues.length; i++) {
    const gap = cues[i + 1]!.start - cues[i]!.end;
    if (gap > 0 && gap < 0.25) cues[i]!.end = cues[i + 1]!.start;
    if (cues[i]!.end - cues[i]!.start < 0.12) cues[i]!.end = Math.min(cues[i]!.start + 0.12, cues[i + 1]!.start);
  }
  return cues;
}

/** Text clips for cues (times in seconds relative to `origin`). */
export function captionClips(cues: Cue[], origin: Flicks, style: CaptionStyle, seq: Sequence): TextClip[] {
  const H = seq.settings.height, size = Math.round(style.size * H);
  return cues.map((c) => {
    const start = origin + secondsToFlicks(c.start), end = origin + secondsToFlicks(Math.max(c.end, c.start + 0.12));
    const text = style.upper ? c.text.toUpperCase() : c.text;
    const clip = newTextClip(start, text);
    clip.name = text;
    clip.duration = Math.max(1, end - start);
    clip.font = { family: style.family, weight: style.weight, italic: false, size: constant(size) };
    clip.fill = constant(SPEAKER_COLORS[(c.speaker ?? 0) % SPEAKER_COLORS.length]!);
    clip.stroke = { color: constant<Color>([0, 0, 0, 1]), width: constant(Math.max(1, Math.round(size * style.outline))) };
    if (style.shadow) clip.shadow = { color: [0, 0, 0, 0.6], blur: size * 0.12, offset: [0, size * 0.05] };
    clip.align = "center";
    clip.transform.position = constant<[number, number]>([0, Math.round(style.y * H)]);
    if (style.pop > 1) {
      const k = secondsToFlicks(0.08);
      clip.transform.scale = { value: [style.pop, style.pop], keyframes: [
        { id: `${clip.id}a`, t: 0, v: [style.pop, style.pop], interp: "bezier" },
        { id: `${clip.id}b`, t: Math.min(k, clip.duration), v: [1, 1], interp: "linear" },
      ] };
    }
    return clip;
  });
}

/** Puts caption clips on a new "Captions" video track at the top. Returns the track id. */
export function placeCaptions(seq: Sequence, clips: TextClip[]): string {
  const track = newTrack("video", seq.videoTracks.length);
  track.name = "Captions";
  track.clips = [...clips].sort((a, b) => a.start - b.start);
  // Never overlap: trim each clip to the next one's start.
  for (let i = 0; i + 1 < track.clips.length; i++) {
    const a = track.clips[i]!, b = track.clips[i + 1]!;
    if (a.start + a.duration > b.start) a.duration = Math.max(1, b.start - a.start);
  }
  seq.videoTracks.push(track);
  return track.id;
}

/* ------------------------------- SRT ------------------------------- */

const ts = (s: number) => {
  const ms = Math.max(0, Math.round(s * 1000));
  const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), sec = Math.floor((ms % 60000) / 1000), r = ms % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")},${String(r).padStart(3, "0")}`;
};
const parseTs = (s: string) => {
  const m = /(\d+):(\d+):(\d+)[,.](\d+)/.exec(s);
  return m ? +m[1]! * 3600 + +m[2]! * 60 + +m[3]! + +m[4]!.padEnd(3, "0").slice(0, 3) / 1000 : NaN;
};

export function parseSRT(src: string): Cue[] {
  const cues: Cue[] = [];
  for (const block of src.replace(/\r/g, "").split(/\n\s*\n/)) {
    const lines = block.split("\n").filter((l) => l.trim() !== "");
    const i = lines.findIndex((l) => l.includes("-->"));
    if (i < 0) continue;
    const [a, b] = lines[i]!.split("-->");
    const start = parseTs(a!), end = parseTs(b!);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    const text = lines.slice(i + 1).join(" ").replace(/<[^>]+>/g, "").trim();
    if (text) cues.push({ start, end, text });
  }
  return cues;
}

export function toSRT(clips: { start: Flicks; duration: Flicks; text: string }[], origin: Flicks = 0): string {
  return [...clips].sort((a, b) => a.start - b.start).map((c, i) =>
    `${i + 1}\n${ts(flicksToSeconds(c.start - origin))} --> ${ts(flicksToSeconds(c.start + c.duration - origin))}\n${c.text}\n`).join("\n");
}

/** Turns plain cues (from SRT) into word timings spread evenly, so they can be regrouped in a punchier style. */
export function cuesToWords(cues: Cue[]): Word[] {
  const out: Word[] = [];
  for (const c of cues) {
    const ws = c.text.split(/\s+/).filter(Boolean);
    const chars = ws.reduce((n, w) => n + w.length + 1, 0) || 1;
    let t = c.start;
    for (const w of ws) {
      const d = ((c.end - c.start) * (w.length + 1)) / chars;
      out.push({ text: w, start: t, end: t + d, speaker: c.speaker });
      t += d;
    }
  }
  return out;
}
