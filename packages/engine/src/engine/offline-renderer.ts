/**
 * Exact (non-realtime) frame rendering for renderFrame, snapshots and export:
 * full-resolution originals, every source awaited, LUTs and stabilisation
 * analysis loaded before the frame is composited.
 */
import { frameDuration, type Color, type Flicks, type Id, type Sequence } from "@apex/contract";
import type { MediaManager } from "../media/media-manager";
import type { Compositor } from "../render/compositor";
import type { LutStore } from "../render/lut-store";
import type { FramePlan } from "../render/plan";
import { buildPlan } from "../render/plan-builder";
import type { TextRasterizer } from "../render/text";
import { SourcePool } from "./source-pool";
import { StabilizeCache, TimelineResolver, type SceneProvider } from "./timeline-resolver";

export interface OfflineDeps {
  media: MediaManager;
  luts: LutStore;
  text: TextRasterizer;
  compositor: () => Compositor | null;
  scenes: () => SceneProvider | null;
  onWarning: (code: string, message: string, mediaId?: Id) => void;
}

export class OfflineRenderer {
  private readonly pool: SourcePool;
  private readonly resolver: TimelineResolver;
  private readonly stab: StabilizeCache;
  private queue: Promise<unknown> = Promise.resolve();
  /** 3D temporal samples per frame (export motion blur); 1 = camera settings only. */
  temporalSamples = 1;

  constructor(private readonly deps: OfflineDeps, maxOpen = 8) {
    this.pool = new SourcePool(deps.media, "offline", maxOpen, () => undefined, (mediaId, e) => {
      deps.onWarning("decode-error", `Decoding ${deps.media.asset(mediaId)?.name ?? "a clip"} failed during render: ${e.message}`, mediaId);
    });
    this.stab = new StabilizeCache(deps.media, () => undefined);
    this.resolver = new TimelineResolver(this.pool, deps.media, deps.text, this.stab, deps.scenes);
  }

  /**
   * Composite the sequence at t into the compositor's "offline" slot. Calls are
   * serialised (one offline frame at a time); the returned plan describes it.
   */
  render(seq: Sequence, t: Flicks, scale: number, background?: Color): Promise<FramePlan> {
    const job = this.queue.then(() => this.renderNow(seq, t, scale, background));
    this.queue = job.catch(() => undefined);
    return job;
  }

  /** Run `fn` right after rendering t, before any other offline render starts. */
  renderThen<T>(seq: Sequence, t: Flicks, scale: number, fn: (plan: FramePlan) => Promise<T> | T, background?: Color): Promise<T> {
    const job = this.queue.then(async () => fn(await this.renderNow(seq, t, scale, background)));
    this.queue = job.catch(() => undefined);
    return job;
  }

  private async renderNow(seq: Sequence, t: Flicks, scale: number, background?: Color): Promise<FramePlan> {
    const comp = this.deps.compositor();
    if (!comp) throw new Error("The renderer isn't initialised");
    const r = this.resolver;
    r.frameDuration = frameDuration(seq.settings.fps);
    r.temporalSamples = this.temporalSamples;
    const input = { seq, t, scale, resolve: r, luts: this.deps.luts, ...(background ? { background } : {}) };
    for (let pass = 0; pass < 4; pass++) {
      r.begin("collect");
      buildPlan(input);
      if (r.waits.length === 0 && !this.deps.luts.busy) break;
      await Promise.all([...r.waits, this.deps.luts.idle()]);
    }
    r.begin("exact");
    const { plan } = buildPlan(input);
    comp.render(plan, "offline");
    this.pool.sweep(r.used, 2000);
    return plan;
  }

  mediaChanged(mediaId: Id): void {
    this.pool.closeMedia(mediaId);
    this.stab.clearMedia(mediaId);
  }

  release(): void { this.pool.closeAll(); }
}
