/** Playback clock: timeline time from a monotonic source (audio clock when available). */
import { FLICKS_PER_SECOND, type Flicks } from "@apex/contract";

export type MonotonicMs = () => number;

export class PlaybackClock {
  private anchorT: Flicks = 0;
  private anchorMs = 0;
  private r = 0;

  constructor(private source: MonotonicMs = () => performance.now()) {}

  /** Swap the time source (e.g. to the audio clock) without a jump. */
  setSource(source: MonotonicMs): void {
    const t = this.time();
    this.source = source;
    this.set(t, this.r);
  }

  set(t: Flicks, rate: number): void {
    this.anchorT = t;
    this.anchorMs = this.source();
    this.r = rate;
  }

  get rate(): number { return this.r; }

  time(): Flicks {
    if (this.r === 0) return this.anchorT;
    return this.anchorT + Math.round(((this.source() - this.anchorMs) * this.r * FLICKS_PER_SECOND) / 1000);
  }
}

/** Wrap / clamp a playhead into [start, end) for looping or stop-at-end. */
export function resolvePlayhead(t: Flicks, rate: number, start: Flicks, end: Flicks, loop: boolean): { t: Flicks; ended: boolean; wrapped: boolean } {
  if (end <= start) return { t: start, ended: true, wrapped: false };
  if (rate >= 0) {
    if (t < end) return { t: Math.max(t, start), ended: false, wrapped: false };
    if (loop) return { t: start + ((t - start) % (end - start)), ended: false, wrapped: true };
    return { t: end, ended: true, wrapped: false };
  }
  if (t > start) return { t: Math.min(t, end), ended: false, wrapped: false };
  if (loop) return { t: end - ((start - t) % (end - start)), ended: false, wrapped: true };
  return { t: start, ended: true, wrapped: false };
}
