/**
 * Supplies the plan builder with frames: decoded video (via a SourcePool),
 * images, text rasters, 3D scene renders and stabilisation data.
 *
 * Modes:
 *  - "play":    newest frame within a short lag window (keeps playback smooth)
 *  - "scrub":   any nearby frame now, the exact one when it arrives
 *  - "collect": record what an exact render needs (offline renders await it)
 *  - "exact":   only exact frames (after collect's promises resolved)
 */
import { clipRateAt, frameDuration, type Flicks, type Id, type MediaAsset, type MediaClip, type Scene3DClip, type TextClip } from "@apex/contract";
import { stabilizationShake, type Shake } from "../core/stabilize";
import type { EvaluatedParams } from "../effects/video-effects";
import type { MediaManager } from "../media/media-manager";
import type { DecodedFrame } from "../media/video-source";
import { TRANSFER_SRGB, type LayerSource } from "../render/plan";
import type { Resolved, SourceResolver, StabilizeSample } from "../render/plan-builder";
import type { TextRasterizer } from "../render/text";
import type { SourcePool } from "./source-pool";

export type ResolveMode = "play" | "scrub" | "collect" | "exact";

/** Renders scene3d clips; returns null when 3D is unavailable. */
export interface SceneProvider {
  /** Synchronous: the rendered image if ready, "pending" while assets load. */
  frame(clip: Scene3DClip, local: Flicks, width: number, height: number, final: boolean, opts?: { frameDuration: Flicks; temporalSamples: number }): Resolved;
  /** Everything frame() needs for this clip is loaded. */
  isReady(clip: Scene3DClip): boolean;
  /** Resolves when isReady(clip) becomes true (or loading failed). */
  ready(clip: Scene3DClip): Promise<void>;
}

export function videoLayer(f: DecodedFrame<VideoFrame>): LayerSource {
  const fr = f.frame;
  return { kind: "video", frame: fr, width: fr.displayWidth || fr.codedWidth, height: fr.displayHeight || fr.codedHeight, transfer: TRANSFER_SRGB, gamut: "rec709" };
}

export class StabilizeCache {
  private shakes = new Map<string, Shake[] | "pending" | null>();
  private loads = new Map<string, Promise<void>>();
  constructor(private readonly media: MediaManager, private readonly onReady: () => void) {}

  private keyOf(asset: MediaAsset, p: EvaluatedParams): { key: string; shakiness: number; accuracy: number; smoothing: number } {
    const shakiness = Math.round(Number(p.shakiness ?? 5));
    const accuracy = Math.round(Number(p.accuracy ?? 15));
    const smoothing = Math.round(Number(p.smoothing ?? 30));
    return { key: `${asset.id}|${asset.path}|${shakiness}|${accuracy}|${smoothing}`, shakiness, accuracy, smoothing };
  }

  /** Promise for an analysis still running (null when done or never started). */
  pending(asset: MediaAsset, p: EvaluatedParams): Promise<void> | null {
    const { key } = this.keyOf(asset, p);
    return this.shakes.get(key) === "pending" ? this.loads.get(key) ?? null : null;
  }

  sample(asset: MediaAsset, sourceTime: Flicks, p: EvaluatedParams): StabilizeSample | null {
    const { key, shakiness, accuracy, smoothing } = this.keyOf(asset, p);
    let s = this.shakes.get(key);
    if (s === undefined) {
      this.shakes.set(key, "pending");
      this.loads.set(key, this.media.stabilization(asset.id, shakiness, accuracy).then((r) => {
        this.shakes.set(key, r ? stabilizationShake(r.frames, smoothing) : null);
        this.loads.delete(key);
        this.onReady();
      }));
      s = "pending";
    }
    if (!s || s === "pending" || s.length === 0 || !asset.video) return null;
    const i = Math.max(0, Math.min(s.length - 1, Math.round(sourceTime / frameDuration(asset.video.fps))));
    const v = s[i]!;
    return { dx: v.dx, dy: v.dy, angle: v.angle, scale: v.scale };
  }

  clearMedia(mediaId: Id): void {
    for (const k of [...this.shakes.keys()]) if (k.startsWith(`${mediaId}|`)) this.shakes.delete(k);
  }
}

export class TimelineResolver implements SourceResolver {
  mode: ResolveMode = "scrub";
  rate = 0;
  /** Frames used that were not exact for their time (play/scrub). */
  approx = 0;
  /** Pool keys touched by the last build (kept open by sweeps). */
  readonly used = new Set<string>();
  /** collect mode: what to await before the exact pass. */
  readonly waits: Promise<unknown>[] = [];
  /** Sequence frame duration and 3D temporal samples (motion blur) for exact renders. */
  frameDuration: Flicks = 0;
  temporalSamples = 1;
  /** Max lag (µs) of a stale frame accepted while playing. */
  playLagUs = 500_000;

  constructor(
    private readonly pool: SourcePool,
    private readonly media: MediaManager,
    private readonly text_: TextRasterizer,
    private readonly stab: StabilizeCache,
    private readonly scenes: () => SceneProvider | null,
  ) {}

  begin(mode: ResolveMode, rate = 0): void {
    this.mode = mode;
    this.rate = rate;
    this.approx = 0;
    this.used.clear();
    this.waits.length = 0;
  }

  asset(mediaId: string): MediaAsset | undefined { return this.media.asset(mediaId); }

  video(clip: MediaClip, _asset: MediaAsset, _role: "main" | "out", _trackId: string, sourceTime: Flicks, timelineT?: Flicks): Resolved {
    this.used.add(this.pool.keyOf(clip));
    switch (this.mode) {
      case "collect": {
        const f = this.pool.peekExact(clip, sourceTime);
        if (f) return videoLayer(f);
        this.waits.push(this.pool.exact(clip, sourceTime));
        return "pending";
      }
      case "exact": {
        const f = this.pool.peek(clip, sourceTime);
        return f ? videoLayer(f) : null;
      }
      default: {
        const r = this.pool.lookup(clip, sourceTime, this.rate * (timelineT === undefined ? clip.speed : clipRateAt(clip, timelineT)), this.mode === "play" ? this.playLagUs : Number.POSITIVE_INFINITY);
        if (r.pending) return "pending";
        if (!r.frame) return null;
        if (r.approximate) this.approx++;
        return videoLayer(r.frame);
      }
    }
  }

  image(asset: MediaAsset): Resolved {
    const r = this.media.imageReady(asset.id);
    if (r === "pending") {
      if (this.mode === "collect") this.waits.push(this.media.imageBitmap(asset.id));
      return this.mode === "exact" ? null : "pending";
    }
    if (!r) return null;
    return { kind: "bitmap", image: r, width: r.width, height: r.height, transfer: TRANSFER_SRGB, gamut: "rec709", key: `img|${asset.id}|${asset.path}`, version: 0 };
  }

  text(clip: TextClip, local: Flicks, rasterScale: number): Resolved {
    const r = this.text_.raster(clip, local, rasterScale);
    if (!r) return null;
    return { kind: "bitmap", image: r.canvas, width: r.width, height: r.height, transfer: TRANSFER_SRGB, gamut: "rec709", key: `text|${r.key}`, version: 0 };
  }

  scene(clip: Scene3DClip, local: Flicks, width: number, height: number): Resolved {
    const sp = this.scenes();
    if (!sp) return null;
    if (this.mode === "collect" && !sp.isReady(clip)) {
      this.waits.push(sp.ready(clip));
      return "pending";
    }
    const final = this.mode === "exact" || this.mode === "collect";
    const r = sp.frame(clip, local, width, height, final, { frameDuration: this.frameDuration, temporalSamples: this.temporalSamples });
    return r === "pending" && this.mode === "exact" ? null : r;
  }

  sequence(id: string) { return this.media.sequence(id); }

  stabilize(asset: MediaAsset, sourceTime: Flicks, params: EvaluatedParams): StabilizeSample | null {
    const s = this.stab.sample(asset, sourceTime, params);
    if (!s && this.mode === "collect") {
      const w = this.stab.pending(asset, params);
      if (w) this.waits.push(w);
    }
    return s;
  }
}
