/**
 * Auto preview downscaling: drops compositing resolution when frames miss their
 * deadline and climbs back when there is headroom (with hysteresis so it doesn't
 * oscillate).
 */
export const QUALITY_LEVELS = [1, 0.5, 0.25] as const;
export type QualityMode = "full" | "half" | "quarter" | "auto";

export function fixedScale(mode: QualityMode): number | null {
  return mode === "full" ? 1 : mode === "half" ? 0.5 : mode === "quarter" ? 0.25 : null;
}

export interface QualitySample {
  /** Wall time spent producing the frame (decode wait + render submit), ms. */
  frameMs: number;
  /** The frame we presented was not the one due (decode or render too slow). */
  late: boolean;
}

export class AutoQuality {
  private level = 0;
  private samples: QualitySample[] = [];
  private lastChange = -Infinity;
  private goodSince = -Infinity;

  constructor(
    private budgetMs: number,
    private readonly opts = { window: 30, downLateFraction: 0.1, downLoad: 0.9, upLoad: 0.5, cooldownMs: 1000, upHoldMs: 3000 },
  ) {}

  get scale(): number { return QUALITY_LEVELS[this.level]!; }

  setFrameBudget(ms: number): void { this.budgetMs = Math.max(1, ms); }

  reset(): void {
    this.level = 0;
    this.samples = [];
    this.lastChange = -Infinity;
    this.goodSince = -Infinity;
  }

  /** Feed one presented frame; returns true when the scale changed. */
  record(s: QualitySample, nowMs: number): boolean {
    this.samples.push(s);
    if (this.samples.length > this.opts.window) this.samples.shift();
    if (this.samples.length < Math.min(10, this.opts.window)) return false;
    if (nowMs - this.lastChange < this.opts.cooldownMs) return false;

    const n = this.samples.length;
    const late = this.samples.filter((x) => x.late).length / n;
    const avg = this.samples.reduce((a, x) => a + x.frameMs, 0) / n;
    const load = avg / this.budgetMs;

    if ((late > this.opts.downLateFraction || load > this.opts.downLoad) && this.level < QUALITY_LEVELS.length - 1) {
      this.level++;
      this.changed(nowMs);
      return true;
    }
    if (late === 0 && load < this.opts.upLoad && this.level > 0) {
      if (this.goodSince === -Infinity) this.goodSince = nowMs;
      if (nowMs - this.goodSince >= this.opts.upHoldMs) {
        this.level--;
        this.changed(nowMs);
        return true;
      }
    } else {
      this.goodSince = -Infinity;
    }
    return false;
  }

  private changed(nowMs: number): void {
    this.lastChange = nowMs;
    this.goodSince = -Infinity;
    this.samples = [];
  }
}
