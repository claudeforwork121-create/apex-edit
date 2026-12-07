/**
 * Renderer-side media registry: import/probe, relink, offline detection,
 * thumbnails, waveforms, proxies, automatic intermediates for codecs this
 * machine can't decode, and decoder/demuxer construction.
 */
import {
  FLICKS_PER_SECOND, flicksToSeconds, secondsToFlicks, type EngineEvents, type Flicks, type Id, type JobStatus,
  type MediaAsset, type MediaKind, type Project,
} from "@apex/contract";
import type { ConformResult, EngineBridge, FileStat, ProbeResult, StabilizeResult, ThumbnailStrip } from "../bridge/channels";
import { LruCache } from "../core/frame-cache";
import { baseName, extensionOf, isHdrTransfer, kindFromPath, BROWSER_IMAGE_EXTENSIONS } from "../core/formats";
import { assetUrl, fileIdentity, mediaUrl, newMediaId } from "./asset-url";
import { GenericDemuxer } from "./demux/generic";
import { Mp4Demuxer, webCodecsChunk } from "./demux/mp4";
import type { VideoDemuxer } from "./demux/types";
import { RangeReader } from "./range-reader";
import { DEFAULT_SOURCE_OPTIONS, VideoSource, hardwareDecodeBroken, webCodecsDecoder } from "./video-source";
import wasmUrl from "web-demuxer/wasm?url";

export type Variant = "original" | "proxy" | "intermediate";

interface DecodeInfo {
  config: VideoDecoderConfig;
  hardware: boolean;
}

interface AssetState {
  asset: MediaAsset;
  stat: FileStat | null;
  key: string | null;
  probe: ProbeResult | null;
  conform: Promise<ConformResult | null> | null;
  peaks: Promise<Int16Array | null> | null;
  strips: Map<number, Promise<ThumbnailStrip | null>>;
  proxies: Partial<Record<"0.5" | "0.25", string>>;
  proxyLookup: Promise<void> | null;
  intermediate: Promise<string | null> | null;
  decodable: Promise<DecodeInfo | null> | null;
  image: Promise<ImageBitmap | null> | null;
  /** Settled image (undefined while loading). */
  imageSettled: ImageBitmap | null | undefined;
  imageWatch: Promise<ImageBitmap | null> | null;
  stab: Map<string, Promise<StabilizeResult | null>>;
  offlineWarned: boolean;
}

type Emit = <K extends keyof EngineEvents>(event: K, ...args: Parameters<EngineEvents[K]>) => void;

export interface OpenedVideo {
  source: VideoSource<EncodedVideoChunk, VideoFrame>;
  variant: Variant;
  path: string;
}

const thumbHeights = (h: number) => Math.max(16, Math.min(720, Math.ceil(h / 16) * 16));

export class MediaManager {
  private states = new Map<Id, AssetState>();
  private demuxers = new Map<string, Promise<{ demuxer: VideoDemuxer; config: VideoDecoderConfig } | null>>();
  private thumbBitmaps = new LruCache<string, ImageBitmap>(192 * 1024 * 1024, (b) => b.close());
  private useProxies = false;
  /** Renderer-side jobs (model inspection etc.) also surface as job events. */
  private localJobSeq = 0;
  /** Called when a proxy/intermediate becomes available so players can reopen sources. */
  onVariantsChanged: ((mediaId: Id) => void) | null = null;

  constructor(private readonly bridge: EngineBridge | null, private readonly emit: Emit) {}

  get proxiesEnabled(): boolean { return this.useProxies; }
  setUseProxies(on: boolean): void {
    if (this.useProxies === on) return;
    this.useProxies = on;
    for (const id of this.states.keys()) this.onVariantsChanged?.(id);
  }

  asset(id: Id): MediaAsset | undefined { return this.states.get(id)?.asset; }

  /* ------------------------------ registry ------------------------------ */

  /** Sequences of the project, for nested sequence clips (renderer and mixer). */
  private sequences = new Map<Id, import("@apex/contract").Sequence>();
  sequence(id: Id): import("@apex/contract").Sequence | undefined { return this.sequences.get(id); }

  syncProject(project: Project): void {
    this.sequences = new Map(project.sequences.map((s) => [s.id, s]));
    const seen = new Set<Id>();
    for (const a of project.media) {
      seen.add(a.id);
      const s = this.states.get(a.id);
      if (!s) this.register(a, null, null);
      else if (s.asset !== a) {
        const pathChanged = s.asset.path !== a.path;
        s.asset = a;
        if (pathChanged) this.resetState(s);
      }
    }
    for (const id of [...this.states.keys()]) if (!seen.has(id) && !this.recentlyImported.has(id)) this.states.delete(id);
  }

  private recentlyImported = new Set<Id>();

  private register(asset: MediaAsset, stat: FileStat | null, probe: ProbeResult | null): AssetState {
    const s: AssetState = {
      asset, stat, probe, key: stat ? fileIdentity(asset.path, stat.sizeBytes, stat.mtimeMs) : null,
      conform: null, peaks: null, strips: new Map(), proxies: {}, proxyLookup: null, intermediate: null,
      decodable: null, image: null, imageSettled: undefined, imageWatch: null, stab: new Map(), offlineWarned: false,
    };
    this.states.set(asset.id, s);
    return s;
  }

  private resetState(s: AssetState): void {
    s.stat = null; s.key = null; s.probe = null; s.conform = null; s.peaks = null; s.strips.clear();
    s.proxies = {}; s.proxyLookup = null; s.intermediate = null; s.decodable = null; s.stab.clear();
    s.imageSettled?.close(); s.image = null; s.imageSettled = undefined;
    this.thumbBitmaps.deleteWhere((k) => k.startsWith(`${s.asset.id}|`));
    this.onVariantsChanged?.(s.asset.id);
  }

  /** Stat + identity key (lazily, for assets loaded from a project). */
  private async ensureStat(s: AssetState): Promise<boolean> {
    if (s.stat && s.key) return s.stat.exists;
    if (!this.bridge) return true;
    const st = await this.bridge.invoke("apex-engine:stat", s.asset.path);
    s.stat = st;
    if (!st.exists) {
      if (!s.offlineWarned) {
        s.offlineWarned = true;
        this.emit("warning", { code: "media-offline", message: `${s.asset.name} is offline (file not found at ${s.asset.path}). Relink it to keep editing.`, mediaId: s.asset.id });
      }
      return false;
    }
    s.key = fileIdentity(s.asset.path, st.sizeBytes, st.mtimeMs);
    return true;
  }

  private async ensureProbe(s: AssetState): Promise<ProbeResult | null> {
    if (s.probe) return s.probe;
    if (!this.bridge || s.asset.kind === "model3d") return null;
    try {
      s.probe = await this.bridge.invoke("apex-engine:probe", s.asset.path);
    } catch {
      s.probe = null;
    }
    return s.probe;
  }

  /* ------------------------------- import ------------------------------- */

  async importFile(path: string, inspectModel: (path: string) => Promise<MediaAsset["model"]>): Promise<MediaAsset> {
    const kind = kindFromPath(path);
    if (!kind) throw new Error(`Unsupported file type: ${baseName(path)}`);
    let stat: FileStat = { exists: true, isFile: true, sizeBytes: 0, mtimeMs: Date.now() };
    if (this.bridge) {
      stat = await this.bridge.invoke("apex-engine:stat", path);
      if (!stat.exists || !stat.isFile) throw new Error(`File not found: ${path}`);
    }
    const asset: MediaAsset = { id: newMediaId(), kind, name: baseName(path), path, sizeBytes: stat.sizeBytes, duration: 0, importedAt: new Date().toISOString() };
    let probe: ProbeResult | null = null;
    if (kind === "model3d") {
      asset.model = await inspectModel(path);
      if (asset.model?.animations.length) asset.duration = Math.max(...asset.model.animations.map((a) => a.duration));
    } else if (this.bridge) {
      try {
        probe = await this.bridge.invoke("apex-engine:probe", path);
      } catch (e) {
        probe = null;
        if (!(await this.ffmpegMissing())) throw new Error(`Can't read ${asset.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (probe) applyProbe(asset, probe);
      else await this.browserProbe(asset);
    } else {
      await this.browserProbe(asset);
    }
    const s = this.register(asset, stat, probe);
    this.recentlyImported.add(asset.id);
    setTimeout(() => this.recentlyImported.delete(asset.id), 60_000);
    this.startBackgroundWork(s);
    return asset;
  }

  async relink(mediaId: Id, newPath: string, inspectModel: (path: string) => Promise<MediaAsset["model"]>): Promise<MediaAsset> {
    const old = this.states.get(mediaId)?.asset;
    const fresh = await this.importFile(newPath, inspectModel);
    this.states.delete(fresh.id);
    const relinked: MediaAsset = { ...fresh, id: mediaId, importedAt: old?.importedAt ?? fresh.importedAt, offline: false };
    if (old?.relativePath) delete relinked.relativePath;
    const s = this.register(relinked, null, null);
    await this.ensureStat(s);
    s.probe = await this.ensureProbe(s);
    this.recentlyImported.add(mediaId);
    setTimeout(() => this.recentlyImported.delete(mediaId), 60_000);
    this.thumbBitmaps.deleteWhere((k) => k.startsWith(`${mediaId}|`));
    this.startBackgroundWork(s);
    this.onVariantsChanged?.(mediaId);
    return relinked;
  }

  private ffmpegKnownMissing: boolean | null = null;
  private async ffmpegMissing(): Promise<boolean> {
    if (this.ffmpegKnownMissing !== null) return this.ffmpegKnownMissing;
    try {
      const h = await this.bridge!.invoke("apex-engine:hello");
      this.ffmpegKnownMissing = !h.ffprobe.available;
    } catch {
      this.ffmpegKnownMissing = true;
    }
    return this.ffmpegKnownMissing;
  }

  /** Probe with browser APIs when ffprobe is unavailable (limited metadata). */
  private async browserProbe(asset: MediaAsset): Promise<void> {
    const url = mediaUrl(asset.path);
    if (asset.kind === "image") {
      const bmp = await createImageBitmap(await (await fetch(url)).blob());
      asset.video = { codec: extensionOf(asset.path), width: bmp.width, height: bmp.height, fps: { num: 30, den: 1 }, pixelFormat: "rgba", bitDepth: 8 };
      bmp.close();
      return;
    }
    if (asset.kind === "video") {
      const d = await this.openDemuxer(asset.path, asset.sizeBytes);
      if (!d) throw new Error(`Can't read ${asset.name} (FFmpeg is not installed and the browser demuxer failed)`);
      const fpsNum = Math.round(1e6 / d.demuxer.info.frameDurationUs * 1000);
      asset.duration = secondsToFlicks(d.demuxer.info.durationUs / 1e6);
      asset.video = { codec: d.config.codec.split(".")[0] ?? d.config.codec, width: d.demuxer.info.codedWidth, height: d.demuxer.info.codedHeight, fps: { num: fpsNum, den: 1000 }, pixelFormat: "yuv420p", bitDepth: 8 };
      return;
    }
    const el = document.createElement("audio");
    el.preload = "metadata";
    el.src = url;
    await new Promise<void>((res, rej) => { el.onloadedmetadata = () => res(); el.onerror = () => rej(new Error(`Can't read ${asset.name}`)); });
    asset.duration = secondsToFlicks(el.duration || 0);
    asset.audio = { codec: extensionOf(asset.path), sampleRate: 48000, channels: 2 };
  }

  private startBackgroundWork(s: AssetState): void {
    const a = s.asset;
    if (a.kind === "video" || a.kind === "audio") {
      if (a.audio) void this.conformed(a.id).catch(() => undefined);
    }
    if (a.kind === "video") {
      void this.strip(s, 72).catch(() => undefined);
      void this.ensureDecodable(s).catch(() => undefined);
    }
  }

  /* ----------------------------- thumbnails ----------------------------- */

  private strip(s: AssetState, height: number): Promise<ThumbnailStrip | null> {
    const h = thumbHeights(height);
    let p = s.strips.get(h);
    if (!p) {
      p = (async () => {
        if (!this.bridge || !(await this.ensureStat(s)) || !s.key) return null;
        const hdr = isHdrTransfer(s.asset.video?.colorTransfer);
        const maxFrames = Math.max(8, Math.min(600, Math.ceil(flicksToSeconds(s.asset.duration) / 2)));
        try {
          return await this.bridge.invoke("apex-engine:thumbnail-strip", s.key, s.asset.path, h, hdr, maxFrames);
        } catch {
          return null;
        }
      })();
      s.strips.set(h, p);
    }
    return p;
  }

  async thumbnail(mediaId: Id, sourceTime: Flicks, height: number, renderModel: (asset: MediaAsset, w: number, h: number) => Promise<ImageBitmap>): Promise<ImageBitmap> {
    const s = this.states.get(mediaId);
    if (!s) throw new Error("Unknown media");
    const a = s.asset;
    const h = Math.max(8, Math.round(height));
    const aspect = a.video ? (a.video.rotation === 90 || a.video.rotation === 270 ? a.video.height / a.video.width : a.video.width / a.video.height) : 16 / 9;
    const w = Math.max(8, Math.round(h * (Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9)));
    if (a.kind === "model3d") return renderModel(a, w, h);
    if (a.kind === "audio") return this.audioThumbnail(s, w, h);
    if (a.kind === "image") {
      const key = `${mediaId}|img|${h}`;
      const hit = this.thumbBitmaps.get(key);
      if (hit) return createImageBitmap(hit);
      const img = await this.imageBitmap(mediaId);
      if (!img) throw new Error(`Can't read ${a.name}`);
      const bmp = await createImageBitmap(img, { resizeWidth: w, resizeHeight: h, resizeQuality: "medium" });
      this.thumbBitmaps.set(key, bmp, w * h * 4);
      return createImageBitmap(bmp);
    }
    // Video: nearest keyframe thumbnail from the strip, else an exact frame from FFmpeg.
    const t = flicksToSeconds(sourceTime);
    const sh = thumbHeights(h);
    const strip = await Promise.race([this.strip(s, sh), new Promise<null>((r) => setTimeout(() => r(null), 2500))]);
    if (strip && strip.times.length) {
      let best = 0;
      for (let i = 1; i < strip.times.length; i++) if (Math.abs(strip.times[i]! - t) < Math.abs(strip.times[best]! - t)) best = i;
      const tol = Math.max(2, flicksToSeconds(a.duration) / Math.max(1, strip.times.length));
      if (Math.abs(strip.times[best]! - t) <= tol) {
        const key = `${mediaId}|strip|${sh}|${best}`;
        let bmp = this.thumbBitmaps.get(key);
        if (!bmp) {
          bmp = await createImageBitmap(new Blob([strip.frames[best]! as Uint8Array<ArrayBuffer>], { type: "image/jpeg" }));
          this.thumbBitmaps.set(key, bmp, bmp.width * bmp.height * 4);
        }
        return createImageBitmap(bmp, { resizeHeight: h, resizeWidth: Math.round((bmp.width * h) / bmp.height), resizeQuality: "medium" });
      }
    }
    const key = `${mediaId}|exact|${h}|${Math.round(t * 10)}`;
    const hit = this.thumbBitmaps.get(key);
    if (hit) return createImageBitmap(hit);
    if (!this.bridge) return this.placeholder(w, h, a.name);
    const jpeg = await this.bridge.invoke("apex-engine:thumbnail", { path: a.path, timeSec: t, height: h, hdr: isHdrTransfer(a.video?.colorTransfer) });
    const bmp = await createImageBitmap(new Blob([jpeg as Uint8Array<ArrayBuffer>], { type: "image/jpeg" }));
    this.thumbBitmaps.set(key, bmp, bmp.width * bmp.height * 4);
    return createImageBitmap(bmp);
  }

  private async audioThumbnail(s: AssetState, w: number, h: number): Promise<ImageBitmap> {
    const c = new OffscreenCanvas(w, h);
    const g = c.getContext("2d")!;
    g.fillStyle = "#1c2a24";
    g.fillRect(0, 0, w, h);
    const wave = await this.waveform(s.asset.id, Math.max(1, w / Math.max(0.001, flicksToSeconds(s.asset.duration)))).catch(() => null);
    g.strokeStyle = "#5fd39a";
    g.beginPath();
    if (wave) {
      const n = wave.length / 2;
      for (let x = 0; x < w; x++) {
        const i = Math.min(n - 1, Math.floor((x / w) * n));
        g.moveTo(x + 0.5, h / 2 - wave[i * 2 + 1]! * h * 0.45);
        g.lineTo(x + 0.5, h / 2 - wave[i * 2]! * h * 0.45);
      }
    } else {
      g.moveTo(0, h / 2); g.lineTo(w, h / 2);
    }
    g.stroke();
    return c.transferToImageBitmap();
  }

  placeholder(w: number, h: number, label: string): ImageBitmap {
    const c = new OffscreenCanvas(w, h);
    const g = c.getContext("2d")!;
    const grd = g.createLinearGradient(0, 0, 0, h);
    grd.addColorStop(0, "#3b4a6b"); grd.addColorStop(1, "#1a1f2b");
    g.fillStyle = grd; g.fillRect(0, 0, w, h);
    g.fillStyle = "#cfd6e6"; g.font = `${Math.max(8, Math.round(h / 6))}px sans-serif`; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText(label.slice(0, 24), w / 2, h / 2);
    return c.transferToImageBitmap();
  }

  /* ------------------------------ waveforms ------------------------------ */

  /** Conformed PCM (48 kHz stereo float) for an asset with audio, generated once and cached on disk. */
  conformed(mediaId: Id, sampleRate = 48000): Promise<ConformResult | null> {
    const s = this.states.get(mediaId);
    if (!s) return Promise.resolve(null);
    if (!s.conform) {
      s.conform = (async () => {
        if (!this.bridge || !s.asset.audio || !(await this.ensureStat(s)) || !s.key) return null;
        const probe = await this.ensureProbe(s);
        const origin = probe ? (probe.video?.startTimeSec ?? probe.audio?.startTimeSec ?? probe.startTimeSec) - probe.startTimeSec : 0;
        try {
          return await this.bridge.invoke("apex-engine:conform-audio", {
            key: s.key, path: s.asset.path, sampleRate, streamIndex: 0, trimStartSec: Math.max(0, origin),
            durationSec: flicksToSeconds(s.asset.duration), label: s.asset.name,
          });
        } catch (e) {
          this.emit("warning", { code: "audio-decode-failed", message: `Can't decode the audio of ${s.asset.name}: ${e instanceof Error ? e.message : String(e)}`, mediaId });
          return null;
        }
      })();
    }
    return s.conform;
  }

  /** Mono samples of an asset's audio between two source times (seconds), resampled to `sampleRate`. */
  async audioSamples(mediaId: Id, startSec: number, endSec: number, sampleRate = 16000): Promise<Float32Array> {
    const c = await this.conformed(mediaId);
    if (!c) return new Float32Array(0);
    const SR = 48000;
    const f0 = Math.max(0, Math.floor(startSec * SR)), f1 = Math.min(c.frames, Math.ceil(endSec * SR));
    if (f1 <= f0) return new Float32Array(0);
    const res = await fetch(mediaUrl(c.pcmPath), { headers: { Range: `bytes=${f0 * 8}-${f1 * 8 - 1}` } });
    const buf = await res.arrayBuffer();
    const st = new Float32Array(buf, 0, Math.floor(buf.byteLength / 4));
    const n = st.length >> 1;
    // Box low-pass over each output period, then pick: fine for speech analysis.
    const ratio = SR / sampleRate, out = new Float32Array(Math.floor(n / ratio));
    for (let i = 0; i < out.length; i++) {
      const a = Math.floor(i * ratio), b = Math.min(n, Math.floor((i + 1) * ratio));
      let sum = 0;
      for (let k = a; k < b; k++) sum += st[2 * k]! + st[2 * k + 1]!;
      out[i] = sum / (2 * Math.max(1, b - a));
    }
    return out;
  }

  private peaks(s: AssetState): Promise<Int16Array | null> {
    if (!s.peaks) {
      s.peaks = (async () => {
        const c = await this.conformed(s.asset.id);
        if (!c) return null;
        const r = await fetch(mediaUrl(c.peaksPath));
        if (!r.ok) return null;
        return new Int16Array(await r.arrayBuffer());
      })().catch(() => null);
    }
    return s.peaks;
  }

  /** Min/max pairs per bucket, normalised to -1..1 (the contract's waveform format). */
  async waveform(mediaId: Id, bucketsPerSecond: number): Promise<Float32Array> {
    const s = this.states.get(mediaId);
    if (!s) throw new Error("Unknown media");
    const durSec = flicksToSeconds(s.asset.duration);
    const n = Math.max(1, Math.ceil(durSec * Math.max(0.001, bucketsPerSecond)));
    const out = new Float32Array(n * 2);
    const peaks = await this.peaks(s);
    if (!peaks) return out;
    return downsamplePeaks(peaks, 1000, bucketsPerSecond, n);
  }

  /* ------------------------------- proxies ------------------------------- */

  private async lookupProxies(s: AssetState): Promise<void> {
    if (!s.proxyLookup) {
      s.proxyLookup = (async () => {
        if (!this.bridge || !(await this.ensureStat(s)) || !s.key) return;
        for (const scale of [0.5, 0.25] as const) {
          const p = await this.bridge.invoke("apex-engine:find-proxy", s.key, scale).catch(() => null);
          if (p) s.proxies[String(scale) as "0.5" | "0.25"] = p;
        }
      })();
    }
    return s.proxyLookup;
  }

  async generateProxy(mediaId: Id, scale: 0.5 | 0.25): Promise<void> {
    const s = this.states.get(mediaId);
    if (!s) throw new Error("Unknown media");
    if (s.asset.kind !== "video") throw new Error("Proxies are only made for video");
    if (!this.bridge) throw new Error("Proxies need the engine's main process (FFmpeg)");
    if (!(await this.ensureStat(s)) || !s.key) throw new Error(`${s.asset.name} is offline`);
    const v = s.asset.video;
    const r = await this.bridge.invoke("apex-engine:proxy", {
      key: s.key, path: s.asset.path, scale, bitDepth: v?.bitDepth ?? 8, hasAlpha: !!v?.hasAlpha,
      hdr: isHdrTransfer(v?.colorTransfer), width: v?.width ?? 1920, height: v?.height ?? 1080, codec: "h264",
      label: `Proxy (${scale === 0.5 ? "½" : "¼"}): ${s.asset.name}`,
    });
    s.proxies[String(scale) as "0.5" | "0.25"] = r.path;
    this.onVariantsChanged?.(mediaId);
  }

  /* --------------------------- decodability --------------------------- */

  private ensureDecodable(s: AssetState): Promise<DecodeInfo | null> {
    if (!s.decodable) {
      s.decodable = (async () => {
        if (!(await this.ensureStat(s))) return null;
        const d = await this.openDemuxer(s.asset.path, s.stat?.sizeBytes ?? 0).catch(() => null);
        if (d) {
          const sup = await checkSupport(d.config);
          if (sup) {
            const v = s.asset.video;
            const heavy = v && (v.width * v.height * (v.fps.num / v.fps.den) > 3840 * 2160 * 30);
            if (!sup.hardware && heavy) {
              this.emit("warning", { code: "software-decode", message: `${s.asset.name} decodes in software on this machine; make a proxy for smooth playback.`, mediaId: s.asset.id });
            }
            return sup;
          }
        }
        // Not decodable by WebCodecs here: make a full-resolution intermediate.
        void this.ensureIntermediate(s);
        return null;
      })().catch(() => null);
    }
    return s.decodable;
  }

  /**
   * Wait until a video can be opened: decodable as is, or once the optimized
   * intermediate exists (made on demand). False when neither will happen.
   */
  async whenDecodable(mediaId: Id): Promise<boolean> {
    const s = this.states.get(mediaId);
    if (!s || s.asset.kind !== "video") return false;
    if (await this.ensureDecodable(s)) return true;
    return !!(await this.ensureIntermediate(s));
  }

  private ensureIntermediate(s: AssetState): Promise<string | null> {
    if (!s.intermediate) {
      s.intermediate = (async () => {
        if (!this.bridge || !s.key) return null;
        const v = s.asset.video;
        const codec = await pickIntermediateCodec(v?.bitDepth ?? 8, isHdrTransfer(v?.colorTransfer), v?.width ?? 1920, v?.height ?? 1080);
        this.emit("warning", {
          code: "codec-unsupported",
          message: `${s.asset.name}: ${v?.codec ?? "this codec"}${v && v.bitDepth > 8 ? ` ${v.bitDepth}-bit` : ""} can't be decoded on this machine, so an optimized ${codec.toUpperCase()} copy is being made (see Jobs).`,
          mediaId: s.asset.id,
        });
        try {
          const r = await this.bridge.invoke("apex-engine:proxy", {
            key: s.key, path: s.asset.path, scale: 1, bitDepth: v?.bitDepth ?? 8, hasAlpha: !!v?.hasAlpha,
            hdr: isHdrTransfer(v?.colorTransfer), width: v?.width ?? 1920, height: v?.height ?? 1080, codec,
            label: `Optimized media: ${s.asset.name}`,
          });
          this.onVariantsChanged?.(s.asset.id);
          return r.path;
        } catch (e) {
          this.emit("error", { code: "intermediate-failed", message: `Couldn't make an optimized copy of ${s.asset.name}: ${e instanceof Error ? e.message : String(e)}`, fatal: false });
          return null;
        }
      })();
    }
    return s.intermediate;
  }

  /* ------------------------------ demux / decode ------------------------------ */

  private openDemuxer(path: string, size: number): Promise<{ demuxer: VideoDemuxer; config: VideoDecoderConfig } | null> {
    let p = this.demuxers.get(path);
    if (!p) {
      p = (async () => {
        const url = mediaUrl(path);
        const ext = extensionOf(path);
        if (["mp4", "mov", "m4v", "3gp"].includes(ext)) {
          try {
            const reader = await RangeReader.open(url, undefined, size || undefined);
            const mp4 = await Mp4Demuxer.open(reader, webCodecsChunk);
            if (mp4) {
              const i = mp4.info;
              const config: VideoDecoderConfig = { codec: i.codec, codedWidth: i.codedWidth, codedHeight: i.codedHeight, optimizeForLatency: true };
              if (i.description) config.description = i.description as Uint8Array<ArrayBuffer>;
              if (i.colorSpace) config.colorSpace = i.colorSpace;
              return { demuxer: mp4, config };
            }
          } catch { /* fall back to web-demuxer */ }
        }
        const g = await GenericDemuxer.open(url, assetUrl(wasmUrl));
        return { demuxer: g, config: { ...g.decoderConfig, optimizeForLatency: true } };
      })().catch(() => null);
      this.demuxers.set(path, p);
      // Bound the demuxer cache (each holds a sample table / WASM instance).
      if (this.demuxers.size > 24) {
        const oldest = this.demuxers.keys().next().value as string;
        const old = this.demuxers.get(oldest);
        this.demuxers.delete(oldest);
        void old?.then((d) => d?.demuxer.close());
      }
    }
    return p;
  }

  /**
   * A fresh decode pipeline for an asset. Picks the proxy (program playback
   * with proxies on), else the original if decodable, else the intermediate.
   */
  async openVideo(mediaId: Id, purpose: "program" | "source" | "offline"): Promise<OpenedVideo | null> {
    const s = this.states.get(mediaId);
    if (!s || s.asset.kind !== "video") return null;
    if (!(await this.ensureStat(s))) return null;
    let path = s.asset.path;
    let variant: Variant = "original";
    if (purpose !== "offline" && this.useProxies) {
      await this.lookupProxies(s);
      const pp = s.proxies["0.5"] ?? s.proxies["0.25"];
      if (pp) { path = pp; variant = "proxy"; }
    }
    if (variant === "original") {
      const dec = await this.ensureDecodable(s);
      if (!dec) {
        const inter = await Promise.race([this.ensureIntermediate(s), new Promise<null>((r) => setTimeout(() => r(null), 50))]);
        if (!inter) return null; // still being made
        path = inter; variant = "intermediate";
      }
    }
    const d = await this.openDemuxer(path, variant === "original" ? s.stat?.sizeBytes ?? 0 : 0);
    if (!d) return null;
    const sup = await checkSupport(d.config);
    if (!sup) return null;
    // A streaming demuxer (web-demuxer) reads from one position in one worker: two sources
    // sharing it (monitor + export) corrupt each other's reads. Each source gets its own.
    let demuxer = d.demuxer, owned = false;
    if (demuxer.table === null) {
      const g = await GenericDemuxer.open(mediaUrl(path), assetUrl(wasmUrl)).catch(() => null);
      if (!g) return null;
      demuxer = g; owned = true;
    }
    const v = s.asset.video;
    const big = (v?.width ?? 0) * (v?.height ?? 0) > 2560 * 1440;
    const source = new VideoSource(demuxer, sup.config, webCodecsDecoder, {
      ...DEFAULT_SOURCE_OPTIONS,
      maxQueue: purpose === "offline" ? 4 : big ? 8 : 12,
      maxDecodeQueue: big ? 4 : 6,
    });
    if (owned) source.ownsDemuxer = true;
    return { source, variant, path };
  }

  /* ------------------------------- images ------------------------------- */

  imageBitmap(mediaId: Id): Promise<ImageBitmap | null> {
    const s = this.states.get(mediaId);
    if (!s) return Promise.resolve(null);
    if (!s.image) {
      s.image = (async () => {
        if (!(await this.ensureStat(s))) return null;
        let path = s.asset.path;
        if (!BROWSER_IMAGE_EXTENSIONS.includes(extensionOf(path))) {
          if (!this.bridge || !s.key) return null;
          path = await this.bridge.invoke("apex-engine:convert-image", { key: s.key, path });
        }
        const r = await fetch(mediaUrl(path));
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return await createImageBitmap(await r.blob(), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
      })().catch((e: unknown) => {
        this.emit("warning", { code: "image-decode-failed", message: `Can't read ${s.asset.name}: ${e instanceof Error ? e.message : String(e)}`, mediaId });
        return null;
      });
    }
    return s.image;
  }

  /** Synchronous peek used by the per-frame plan builder. */
  imageReady(mediaId: Id): ImageBitmap | "pending" | null {
    const s = this.states.get(mediaId);
    if (!s) return null;
    if (s.imageSettled !== undefined) return s.imageSettled;
    const p = this.imageBitmap(mediaId);
    if (s.imageWatch !== p) {
      s.imageWatch = p;
      void p.then((b) => {
        if (s.image === p) s.imageSettled = b;
        this.onImageReady?.();
      });
    }
    return "pending";
  }
  /** An image finished loading (paused players re-render). */
  onImageReady: (() => void) | null = null;

  /* --------------------------- stabilisation --------------------------- */

  stabilization(mediaId: Id, shakiness: number, accuracy: number): Promise<StabilizeResult | null> {
    const s = this.states.get(mediaId);
    if (!s) return Promise.resolve(null);
    const k = `${shakiness}|${accuracy}`;
    let p = s.stab.get(k);
    if (!p) {
      p = (async () => {
        if (!this.bridge || !(await this.ensureStat(s)) || !s.key) return null;
        return this.bridge.invoke("apex-engine:stabilize", { key: s.key, path: s.asset.path, shakiness, accuracy, label: s.asset.name });
      })().catch((e: unknown) => {
        this.emit("warning", { code: "stabilize-failed", message: `Stabilization analysis failed for ${s.asset.name}: ${e instanceof Error ? e.message : String(e)}`, mediaId });
        return null;
      });
      s.stab.set(k, p);
    }
    return p;
  }

  /** Emit a renderer-side job status (e.g. 3D model inspection). */
  localJob(kind: JobStatus["kind"], label: string): { progress(p: number): void; done(): void; fail(e: unknown): void } {
    const id = `rjob_${(this.localJobSeq++).toString(36)}`;
    const base = { id, kind, label };
    this.emit("job", { ...base, progress: 0, state: "running" });
    return {
      progress: (p) => this.emit("job", { ...base, progress: Math.max(0, Math.min(1, p)), state: "running" }),
      done: () => this.emit("job", { ...base, progress: 1, state: "done" }),
      fail: (e) => this.emit("job", { ...base, progress: 1, state: "failed", error: e instanceof Error ? e.message : String(e) }),
    };
  }

  dispose(): void {
    for (const p of this.demuxers.values()) void p.then((d) => d?.demuxer.close());
    this.demuxers.clear();
    this.thumbBitmaps.clear();
    this.states.clear();
  }
}

/* ------------------------------ helpers ------------------------------ */

export function applyProbe(asset: MediaAsset, probe: ProbeResult): void {
  asset.kind = probe.kind as MediaKind;
  asset.duration = probe.kind === "image" ? 0 : Math.round(probe.durationSec * FLICKS_PER_SECOND);
  if (probe.video) {
    const v = probe.video;
    asset.video = {
      codec: v.codec, width: v.width, height: v.height, fps: v.fps, pixelFormat: v.pixelFormat, bitDepth: v.bitDepth,
      ...(v.colorSpace ? { colorSpace: v.colorSpace } : {}),
      ...(v.colorTransfer ? { colorTransfer: v.colorTransfer } : {}),
      ...(v.rotation ? { rotation: v.rotation } : {}),
      ...(v.hasAlpha ? { hasAlpha: true } : {}),
      ...(v.frameCount ? { frameCount: v.frameCount } : {}),
      ...(v.variableFrameRate ? { variableFrameRate: true } : {}),
    };
  }
  if (probe.audio) {
    asset.audio = { codec: probe.audio.codec, sampleRate: probe.audio.sampleRate, channels: probe.audio.channels, ...(probe.audio.channelLayout ? { channelLayout: probe.audio.channelLayout } : {}) };
  }
}

/** Min/max downsampling of Int16 peak pairs at `srcRate` buckets/s to `dstRate` buckets/s. */
export function downsamplePeaks(peaks: Int16Array, srcRate: number, dstRate: number, n: number): Float32Array {
  const out = new Float32Array(n * 2);
  const srcN = Math.floor(peaks.length / 2);
  const ratio = srcRate / Math.max(1e-6, dstRate);
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * ratio);
    const b = Math.max(a + 1, Math.floor((i + 1) * ratio));
    let mn = 32767, mx = -32767;
    for (let j = a; j < b && j < srcN; j++) {
      const lo = peaks[j * 2]!, hi = peaks[j * 2 + 1]!;
      if (lo < mn) mn = lo;
      if (hi > mx) mx = hi;
    }
    if (mx < mn) { mn = 0; mx = 0; }
    out[i * 2] = mn / 32767;
    out[i * 2 + 1] = mx / 32767;
  }
  return out;
}

const supportCache = new Map<string, Promise<DecodeInfo | null>>();

/** Hardware first, then any decoder; null when WebCodecs can't decode the stream at all. */
export function checkSupport(config: VideoDecoderConfig): Promise<DecodeInfo | null> {
  if (typeof VideoDecoder === "undefined") return Promise.resolve(null);
  const hwBroken = hardwareDecodeBroken(config.codec);
  const key = `${config.codec}|${config.codedWidth}x${config.codedHeight}|${config.description ? (config.description as ArrayBufferView).byteLength : 0}|${hwBroken ? "sw" : ""}`;
  let p = supportCache.get(key);
  if (!p) {
    p = (async () => {
      for (const hardwareAcceleration of hwBroken ? ["prefer-software", "no-preference"] as const : ["prefer-hardware", "no-preference"] as const) {
        try {
          const r = await VideoDecoder.isConfigSupported({ ...config, hardwareAcceleration });
          if (r.supported) return { config: { ...config, hardwareAcceleration }, hardware: hardwareAcceleration === "prefer-hardware" };
        } catch { /* invalid config for this mode */ }
      }
      return null;
    })();
    supportCache.set(key, p);
  }
  return p;
}

/** Intermediate codec this machine can decode, best quality first. */
export async function pickIntermediateCodec(bitDepth: number, hdr: boolean, width: number, height: number): Promise<"h264" | "hevc" | "av1"> {
  const big = width > 4096 || height > 4096;
  const tests: ["h264" | "hevc" | "av1", string][] = bitDepth > 8 || hdr
    ? [["hevc", "hvc1.2.4.L153.B0"], ["av1", "av01.0.13M.10"], ["h264", "avc1.640033"]]
    : big ? [["hevc", "hvc1.1.6.L183.B0"], ["av1", "av01.0.16M.08"], ["h264", "avc1.640033"]] : [["h264", "avc1.640033"], ["hevc", "hvc1.1.6.L153.B0"]];
  if (typeof VideoDecoder === "undefined") return "h264";
  for (const [name, codec] of tests) {
    try {
      const r = await VideoDecoder.isConfigSupported({ codec, codedWidth: Math.min(width, 8192), codedHeight: Math.min(height, 4320), hardwareAcceleration: "prefer-hardware" });
      if (r.supported) return name;
    } catch { /* try next */ }
  }
  return "h264";
}
