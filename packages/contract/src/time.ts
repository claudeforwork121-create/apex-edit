/**
 * Time model.
 *
 * All timeline times are integer FLICKS (1/705,600,000 s). A flick divides evenly
 * into every common frame rate (23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 90,
 * 100, 119.88, 120) and audio rate (44.1k, 48k, 96k), so edits stay frame-exact
 * with no floating-point drift. JS numbers hold flicks exactly up to ~147 days.
 */
export type Flicks = number;

export const FLICKS_PER_SECOND = 705_600_000;

/** Frame rate as an exact rational, e.g. {num: 120000, den: 1001} for 119.88. */
export interface Rational {
  num: number;
  den: number;
}

export const secondsToFlicks = (s: number): Flicks => Math.round(s * FLICKS_PER_SECOND);
export const flicksToSeconds = (f: Flicks): number => f / FLICKS_PER_SECOND;

/** Duration of one frame in flicks. Exact for all supported rates. */
export const frameDuration = (fps: Rational): Flicks =>
  Math.round((FLICKS_PER_SECOND * fps.den) / fps.num);

export const rationalToNumber = (r: Rational): number => r.num / r.den;

/** Snap a time to the nearest frame boundary. */
export const snapToFrame = (t: Flicks, fps: Rational): Flicks => {
  const fd = frameDuration(fps);
  return Math.round(t / fd) * fd;
};

export const flicksToFrame = (t: Flicks, fps: Rational): number =>
  Math.round(t / frameDuration(fps));

export const frameToFlicks = (frame: number, fps: Rational): Flicks =>
  frame * frameDuration(fps);

/** HH:MM:SS:FF timecode (non-drop-frame). */
export const formatTimecode = (t: Flicks, fps: Rational): string => {
  const nominal = Math.round(rationalToNumber(fps));
  const totalFrames = Math.max(0, flicksToFrame(t, fps));
  const ff = totalFrames % nominal;
  const totalSec = Math.floor(totalFrames / nominal);
  const ss = totalSec % 60;
  const mm = Math.floor(totalSec / 60) % 60;
  const hh = Math.floor(totalSec / 3600);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(hh)}:${p(mm)}:${p(ss)}:${p(ff, String(nominal - 1).length)}`;
};

export const COMMON_FRAME_RATES: { label: string; fps: Rational }[] = [
  { label: "23.976", fps: { num: 24000, den: 1001 } },
  { label: "24", fps: { num: 24, den: 1 } },
  { label: "25", fps: { num: 25, den: 1 } },
  { label: "29.97", fps: { num: 30000, den: 1001 } },
  { label: "30", fps: { num: 30, den: 1 } },
  { label: "48", fps: { num: 48, den: 1 } },
  { label: "50", fps: { num: 50, den: 1 } },
  { label: "59.94", fps: { num: 60000, den: 1001 } },
  { label: "60", fps: { num: 60, den: 1 } },
  { label: "100", fps: { num: 100, den: 1 } },
  { label: "119.88", fps: { num: 120000, den: 1001 } },
  { label: "120", fps: { num: 120, den: 1 } },
];
