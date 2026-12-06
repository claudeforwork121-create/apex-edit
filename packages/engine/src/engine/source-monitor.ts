/**
 * Source monitor: plays one raw media asset on its own canvas (2D context,
 * GPU-accelerated drawImage of VideoFrames), with J/K/L shuttle rates.
 */
import { FLICKS_PER_SECOND, frameDuration, type Flicks, type MediaAsset, type SourcePlayer } from "@apex/contract";
import { PlaybackClock } from "../core/clock";
import type { MediaManager, OpenedVideo } from "../media/media-manager";
import { letterbox } from "../render/compositor";
import { flicksToUs } from "./source-pool";
import { snapDown } from "./program-player";

/** Audio for the source monitor (implemented by the audio engine). */
export interface SourceAudio {
  startSource(asset: MediaAsset, t: Flicks, rate: number): void;
  stopSource(): void;
  sourceHeardTime(): Flicks | null;
}

type Drawable = CanvasImageSource & { readonly width?: number };

export class SourceMonitor implements SourcePlayer {
  private readonly g: CanvasRenderingContext2D | null;
  private video: OpenedVideo | null = null;
  private image: ImageBitmap | null = null;
  private wave: Float32Array | null = null;
  private poster: ImageBitmap | null = null;
  private readonly clock = new PlaybackClock();
  private t: Flicks = 0;
  private rate = 0;
  private raf = 0;
  private disposed = false;
  private dirty = true;
  private exact = false;
  private lastEmitted: Flicks = -1;
  private readonly listeners = new Set<(t: Flicks) => void>();
  private waiters: { t: Flicks; resolve: () => void }[] = [];
  private readonly fd: Flicks;
  private readonly duration: Flicks;

  private constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly asset: MediaAsset,
    private readonly media: MediaManager,
    private readonly audio: SourceAudio | null,
  ) {
    this.g = canvas.getContext("2d", { alpha: false, desynchronized: true });
    this.fd = asset.video ? frameDuration(asset.video.fps) : Math.round(FLICKS_PER_SECOND / 30);
    this.duration = Math.max(0, asset.duration);
  }

  static async open(canvas: HTMLCanvasElement, asset: MediaAsset, media: MediaManager, audio: SourceAudio | null,
    poster: (asset: MediaAsset, w: number, h: number) => Promise<ImageBitmap>): Promise<SourceMonitor> {
    const m = new SourceMonitor(canvas, asset, media, audio);
    if (asset.kind === "video") {
      m.video = await media.openVideo(asset.id, "source");
      if (!m.video) {
        // Not decodable yet (an optimized copy may be on its way): show a still from FFmpeg.
        m.poster = await media.thumbnail(asset.id, 0, 360, poster).catch(() => null);
      }
    } else if (asset.kind === "image") {
      m.image = await media.imageBitmap(asset.id);
    } else if (asset.kind === "audio") {
      m.wave = await media.waveform(asset.id, 200).catch(() => null);
    } else {
      m.poster = await poster(asset, 640, 360).catch(() => null);
    }
    m.schedule();
    return m;
  }

  play(): void { this.setRate(1); }

  pause(): void {
    if (this.rate === 0) return;
    this.t = snapDown(this.currentTime(), this.fd);
    this.rate = 0;
    this.clock.set(this.t, 0);
    this.audio?.stopSource();
    this.dirty = true;
    this.schedule();
  }

  setRate(rate: number): void {
    if (!Number.isFinite(rate) || rate === 0) { this.pause(); return; }
    if (this.asset.kind === "image" || this.duration <= 0) return;
    let t = this.rate !== 0 ? this.currentTime() : this.t;
    if (rate > 0 && t >= this.duration - this.fd) t = 0;
    if (rate < 0 && t <= 0) t = Math.max(0, this.duration - this.fd);
    this.t = t;
    this.rate = rate;
    this.clock.set(t, rate);
    this.audio?.startSource(this.asset, t, rate);
    this.schedule();
  }

  seek(t: Flicks): Promise<void> {
    const target = Math.max(0, Math.min(Math.round(t), Math.max(0, this.duration - (this.asset.kind === "video" ? this.fd : 0))));
    this.t = target;
    this.clock.set(target, this.rate);
    if (this.rate !== 0) this.audio?.startSource(this.asset, target, this.rate);
    this.dirty = true;
    this.exact = false;
    const p = new Promise<void>((resolve) => this.waiters.push({ t: target, resolve }));
    this.schedule();
    return p;
  }

  getTime(): Flicks { return this.rate !== 0 ? this.currentTime() : this.t; }

  onTime(cb: (t: Flicks) => void): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }

  resize(width: number, height: number, dpr: number): void {
    const w = Math.max(1, Math.round(width * dpr)), h = Math.max(1, Math.round(height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.dirty = true;
    this.schedule();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.audio?.stopSource();
    this.video?.source.close();
    this.poster?.close();
    this.listeners.clear();
    for (const w of this.waiters) w.resolve();
    this.waiters = [];
  }

  /* ---------------------------------------------------------------- */

  private currentTime(): Flicks {
    const heard = this.rate !== 0 ? this.audio?.sourceHeardTime() : null;
    if (heard !== null && heard !== undefined) { this.clock.set(heard, this.rate); return heard; }
    return this.clock.time();
  }

  private schedule(): void {
    if (this.raf || this.disposed) return;
    this.raf = requestAnimationFrame(this.tick);
  }

  private readonly tick = (): void => {
    this.raf = 0;
    if (this.disposed) return;
    let again = false;
    if (this.rate !== 0) {
      let t = this.currentTime();
      const end = Math.max(0, this.duration - this.fd);
      if (t >= end && this.rate > 0) { t = end; this.pauseAt(t); }
      else if (t <= 0 && this.rate < 0) { t = 0; this.pauseAt(t); }
      else again = true;
      this.t = t;
    }
    const ft = this.asset.kind === "video" ? snapDown(this.t, this.fd) : this.t;
    const drawn = this.draw(ft);
    if (!drawn) again = true;
    if (this.waiters.length) {
      const done = drawn && this.exact;
      this.waiters = this.waiters.filter((w) => { if (done || this.rate !== 0) { w.resolve(); return false; } return true; });
      if (this.waiters.length) again = true;
    }
    if (ft !== this.lastEmitted && drawn) {
      this.lastEmitted = ft;
      for (const cb of [...this.listeners]) {
        try { cb(ft); } catch (e) { console.warn("[engine] source monitor listener threw", e); }
      }
    }
    if (again || this.rate !== 0) this.schedule();
  };

  private pauseAt(t: Flicks): void {
    this.rate = 0;
    this.clock.set(t, 0);
    this.audio?.stopSource();
  }

  /** Returns false while waiting for the exact frame. */
  private draw(t: Flicks): boolean {
    const g = this.g;
    if (!g) return true;
    const cw = this.canvas.width, ch = this.canvas.height;
    let src: Drawable | null = null;
    let sw = 0, sh = 0;
    this.exact = true;
    if (this.video) {
      const s = this.video.source;
      const us = flicksToUs(t);
      s.request(us, this.rate);
      let f = s.get(us);
      if (!f) {
        f = s.nearest(us);
        this.exact = false;
        if (!f) return false;
      }
      src = f.frame;
      sw = f.frame.displayWidth; sh = f.frame.displayHeight;
    } else if (this.image) {
      src = this.image; sw = this.image.width; sh = this.image.height;
    } else if (this.poster) {
      src = this.poster; sw = this.poster.width; sh = this.poster.height;
    }
    if (!this.dirty && !src && !this.wave) return true;
    g.fillStyle = "#000";
    g.fillRect(0, 0, cw, ch);
    if (src && sw > 0 && sh > 0) {
      const rot = this.asset.kind === "video" ? this.asset.video?.rotation ?? 0 : 0;
      const swap = rot === 90 || rot === 270;
      const r = letterbox(cw, ch, swap ? sh : sw, swap ? sw : sh);
      g.save();
      g.translate((r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2);
      if (rot) g.rotate((rot * Math.PI) / 180);
      const dw = swap ? r.y1 - r.y0 : r.x1 - r.x0, dh = swap ? r.x1 - r.x0 : r.y1 - r.y0;
      g.imageSmoothingQuality = "high";
      g.drawImage(src, -dw / 2, -dh / 2, dw, dh);
      g.restore();
    } else if (this.wave) {
      this.drawWave(g, cw, ch, t);
    }
    this.dirty = false;
    return true;
  }

  private drawWave(g: CanvasRenderingContext2D, w: number, h: number, t: Flicks): void {
    const wave = this.wave!;
    const n = wave.length / 2;
    g.fillStyle = "#101a15";
    g.fillRect(0, 0, w, h);
    g.strokeStyle = "#5fd39a";
    g.beginPath();
    for (let x = 0; x < w; x++) {
      const i = Math.min(n - 1, Math.floor((x / w) * n));
      g.moveTo(x + 0.5, h / 2 - wave[i * 2 + 1]! * h * 0.45);
      g.lineTo(x + 0.5, h / 2 - wave[i * 2]! * h * 0.45);
    }
    g.stroke();
    if (this.duration > 0) {
      const x = Math.round((t / this.duration) * w) + 0.5;
      g.strokeStyle = "#fff";
      g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke();
    }
  }
}
