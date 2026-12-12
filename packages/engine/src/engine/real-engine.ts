/**
 * The real Apex Edit engine (renderer half): implements the contract's Engine
 * on top of the media manager, compositor, program player, offline renderer,
 * audio engine, exporter and 3D scene renderer.
 */
import { createCadService } from "../cad/client";
import { createMocapService } from "./mocap-tracker";
import {
  type Engine, type EngineCapabilities, type EngineEvents, type EncoderInfo, type EffectDescriptor, type ExportHandle,
  type ExportJob, type ExportPreset, type ExportProgress, type Flicks, type Id, type MediaAsset, type PlaybackState,
  type MediaClip, type ModelMotion, type Project, type SceneViewport, type SourcePlayer, type TransitionDescriptor,
} from "@apex/contract";
import { FLICKS_PER_SECOND, flicksToSeconds, secondsToFlicks } from "@apex/contract";
import type { AudioDriver } from "../audio/driver";
import { getBridge, mediaUrl } from "../bridge/client";
import type { EngineBridge, MainEvent } from "../bridge/channels";
import { Emitter } from "../core/emitter";
import { IMPORT_EXTENSIONS, MODEL3D_FORMATS } from "../core/formats";
import type { QualityMode } from "../core/quality";
import { AUDIO_EFFECTS } from "../effects/audio-effects";
import { TRANSITIONS } from "../effects/transitions";
import { VIDEO_EFFECTS } from "../effects/video-effects";
import { EXPORT_PRESETS } from "../export/presets";
import { MediaManager } from "../media/media-manager";
import type { Compositor } from "../render/compositor";
import { LutStore } from "../render/lut-store";
import { TextRasterizer } from "../render/text";
import { WebGL2Compositor } from "../render/webgl2";
import { WebGPUCompositor } from "../render/webgpu";
import { probeHardwareDecode } from "./capabilities";
import { OfflineRenderer } from "./offline-renderer";
import { previewOutput, ProgramPlayer } from "./program-player";
import { accumulateScopes, blankScopes, drawScopes, type ScopeKind } from "./scopes";
import { SourceMonitor, type SourceAudio } from "./source-monitor";
import { SourcePool } from "./source-pool";
import type { SceneProvider } from "./timeline-resolver";

/** Optional subsystems wired in by createEngine (kept separate so each loads lazily). */
export interface EngineModules {
  audio?: (ctx: { audioContext?: AudioContext; media: MediaManager; bridge: EngineBridge | null; emit: RealEngine["emitPublic"] }) => Promise<(AudioDriver & SourceAudio) | null>;
  scenes?: (ctx: { media: MediaManager; emit: RealEngine["emitPublic"]; project: () => Project | null }) => Promise<SceneModule | null>;
  exporter?: (ctx: ExporterContext) => (job: ExportJob, onProgress: (p: ExportProgress) => void) => ExportHandle;
}

export interface SceneModule {
  provider: SceneProvider;
  createViewport(canvas: HTMLCanvasElement, sceneId: Id): Promise<SceneViewport>;
  renderThumbnail(sceneId: Id, t: Flicks, width: number, height: number): Promise<ImageBitmap>;
  modelPoster(asset: MediaAsset, width: number, height: number, opts?: { framing?: "object" | "map" }): Promise<ImageBitmap>;
  inspectModel(path: string): Promise<MediaAsset["model"]>;
  modelMotion(asset: MediaAsset, opts?: { clipName?: string; fps?: number }): Promise<ModelMotion | null>;
  setProject(project: Project): void;
  /** Called when a model finishes loading (re-render frames that show it). */
  setOnChange(cb: () => void): void;
  dispose(): void;
}

export interface ExporterContext {
  bridge: EngineBridge | null;
  media: MediaManager;
  offline: OfflineRenderer;
  compositor: () => Compositor | null;
  project: () => Project | null;
  encoders: () => EncoderInfo[];
  emit: RealEngine["emitPublic"];
  audio: () => (AudioDriver & SourceAudio) | null;
}

const DEFAULT_CAPS: EngineCapabilities = {
  gpuName: "",
  renderBackend: "webgl2",
  hardwareDecode: [],
  encoders: [],
  importExtensions: { video: IMPORT_EXTENSIONS.video, audio: IMPORT_EXTENSIONS.audio, image: IMPORT_EXTENSIONS.image, model3d: IMPORT_EXTENSIONS.model3d },
  model3dFormats: MODEL3D_FORMATS,
  maxPreviewResolution: { width: 3840, height: 2160 },
};

export class RealEngine implements Engine {
  private readonly emitter = new Emitter<EngineEvents>();
  readonly emitPublic = <K extends keyof EngineEvents>(event: K, ...args: Parameters<EngineEvents[K]>): void => this.emitter.emit(event, ...args);
  private readonly bridge: EngineBridge | null = getBridge();
  private readonly media = new MediaManager(this.bridge, this.emitPublic);
  private readonly luts = new LutStore((path) => this.readText(path));
  private readonly text = new TextRasterizer();
  /** CAD Part Studio kernel (worker starts on first use). */
  readonly cad = createCadService();
  readonly mocap = createMocapService(this.bridge, (id, s, maxHeight) => this.getSourceFrame(id, secondsToFlicks(s), { maxHeight }));
  private comp: Compositor | null = null;
  private player: ProgramPlayer | null = null;
  private offline: OfflineRenderer | null = null;
  private audio: (AudioDriver & SourceAudio) | null = null;
  private scenes: SceneModule | null = null;
  private exportFn: ((job: ExportJob, onProgress: (p: ExportProgress) => void) => ExportHandle) | null = null;
  private project: Project | null = null;
  private activeSeqId: Id | null = null;
  private caps: EngineCapabilities = { ...DEFAULT_CAPS };
  private encoders: EncoderInfo[] = [];
  private initPromise: Promise<void> | null = null;
  private unsubBridge: (() => void) | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private quality: QualityMode = "auto";
  private hdrPreview = false;
  private masterVolume = 1;
  private pendingResize: [number, number, number] | null = null;
  private sources = new Set<SourceMonitor>();
  /** Exact source decoding for getSourceFrame (motion tracking), separate from playback. */
  private trackPool: SourcePool | null = null;
  private trackQueue: Promise<unknown> = Promise.resolve();
  private disposed = false;

  constructor(private readonly modules: EngineModules = {}) {
    this.media.onVariantsChanged = (id) => { this.player?.mediaChanged(id); this.offline?.mediaChanged(id); this.trackPool?.closeMedia(id); };
    this.media.onImageReady = () => this.player?.invalidate(false);
    this.luts.onLoaded = () => this.player?.invalidate(true);
    this.luts.onError = (path, message) => this.emitPublic("warning", { code: "lut-load-failed", message: `Can't load LUT ${path}: ${message}` });
  }

  /* ------------------------------- setup ------------------------------- */

  init(opts: { programCanvas: HTMLCanvasElement; audioContext?: AudioContext }): Promise<void> {
    if (!this.initPromise) this.initPromise = this.doInit(opts);
    return this.initPromise;
  }

  private async doInit(opts: { programCanvas: HTMLCanvasElement; audioContext?: AudioContext }): Promise<void> {
    this.canvas = opts.programCanvas;
    if (this.bridge) {
      this.unsubBridge = this.bridge.onEvent((ev) => this.onMainEvent(ev));
      void this.bridge.invoke("apex-engine:subscribe").catch(() => undefined);
      void this.bridge.invoke("apex-engine:hello").then((h) => {
        if (!h.ffmpeg.available || !h.ffprobe.available) {
          this.emitPublic("warning", {
            code: "ffmpeg-missing",
            message: "FFmpeg wasn't found, so importing many formats, proxies, waveforms and export won't work. Run \"npm run fetch-resources\" or install FFmpeg.",
          });
        }
      }).catch(() => undefined);
    } else {
      console.warn("[engine] no main-process bridge (window.apexEngine); running renderer-only");
    }

    this.comp = await WebGPUCompositor.create(opts.programCanvas, this.luts);
    if (!this.comp) this.comp = WebGL2Compositor.create(opts.programCanvas, this.luts);
    if (!this.comp) throw new Error("No GPU rendering backend is available (WebGPU and WebGL2 both failed)");
    if (this.comp instanceof WebGL2Compositor && this.comp.lowPrecision) {
      this.emitPublic("warning", { code: "low-precision-render", message: "This GPU can't render to float textures; previews use 8-bit compositing and may band." });
    }
    this.watchDevice(this.comp);

    const deps = {
      media: this.media, luts: this.luts, text: this.text,
      compositor: () => this.comp,
      scenes: () => this.scenes?.provider ?? null,
      audio: () => this.audio,
      emit: this.emitPublic,
    };
    this.player = new ProgramPlayer(deps, opts.programCanvas);
    if (this.hdrPreview) this.player.setHdrPreview(true);
    this.player.setQuality(this.quality);
    this.offline = new OfflineRenderer({
      media: this.media, luts: this.luts, text: this.text,
      compositor: () => this.comp,
      scenes: () => this.scenes?.provider ?? null,
      onWarning: (code, message, mediaId) => this.emitPublic("warning", { code, message, ...(mediaId ? { mediaId } : {}) }),
    });
    if (this.pendingResize) this.player.resize(...this.pendingResize);

    // Subsystems load in parallel; each degrades on its own.
    const audioP = this.modules.audio
      ? this.modules.audio({ ...(opts.audioContext ? { audioContext: opts.audioContext } : {}), media: this.media, bridge: this.bridge, emit: this.emitPublic })
        .catch((e: unknown) => { this.emitPublic("warning", { code: "audio-unavailable", message: `Audio playback is unavailable: ${errText(e)}` }); return null; })
      : Promise.resolve(null);
    const scenesP = this.modules.scenes
      ? this.modules.scenes({ media: this.media, emit: this.emitPublic, project: () => this.project })
        .catch((e: unknown) => { this.emitPublic("warning", { code: "3d-unavailable", message: `3D scenes are unavailable: ${errText(e)}` }); return null; })
      : Promise.resolve(null);
    const [audio, scenes, hwDecode] = await Promise.all([audioP, scenesP, probeHardwareDecode().catch(() => [])]);
    this.audio = audio;
    this.audio?.setMasterVolume(this.masterVolume);
    this.scenes = scenes;
    this.scenes?.setOnChange(() => this.player?.invalidate(true));
    if (this.project) this.scenes?.setProject(this.project);
    if (this.modules.exporter) {
      this.exportFn = this.modules.exporter({
        bridge: this.bridge, media: this.media, offline: this.offline, compositor: () => this.comp,
        project: () => this.project, encoders: () => this.encoders, emit: this.emitPublic, audio: () => this.audio,
      });
    }
    this.encoders = await this.loadEncoders(4000);
    const max = Math.min(this.comp.maxTextureSize, 16384);
    this.caps = {
      ...DEFAULT_CAPS,
      gpuName: this.comp.gpuName,
      renderBackend: this.comp.kind,
      hardwareDecode: hwDecode,
      encoders: this.encoders,
      maxPreviewResolution: { width: max, height: max },
    };
    this.applyActiveSequence();
  }

  private watchDevice(comp: Compositor): void {
    comp.onNeedsRedraw = () => this.player?.invalidate(true);
    comp.onDeviceLost = (reason) => {
      if (this.disposed) return;
      this.emitPublic("error", { code: "gpu-device-lost", message: `The GPU device was lost (${reason}); restarting the renderer.`, fatal: false });
      void this.recoverDevice();
    };
  }

  private async recoverDevice(): Promise<void> {
    const canvas = this.canvas;
    const old = this.comp;
    if (!canvas || !old) return;
    old.dispose();
    let next: Compositor | null = null;
    if (old.kind === "webgpu") next = await WebGPUCompositor.create(canvas, this.luts);
    else next = WebGL2Compositor.create(canvas, this.luts);
    if (!next) {
      this.comp = null;
      this.emitPublic("error", { code: "gpu-unavailable", message: "The GPU renderer couldn't be restarted. Save your project and restart Apex Edit.", fatal: true });
      return;
    }
    this.comp = next;
    this.watchDevice(next);
    this.player?.invalidate(true);
  }

  private async loadEncoders(timeoutMs: number): Promise<EncoderInfo[]> {
    if (!this.bridge) return [];
    const p = this.bridge.invoke("apex-engine:encoders", false).then((r) => r).catch(() => [] as EncoderInfo[]);
    const timeout = new Promise<null>((r) => setTimeout(() => r(null), timeoutMs));
    const first = await Promise.race([p, timeout]);
    if (first) return first;
    // Detection is still running in main: fill capabilities in when it lands.
    void p.then((list) => { this.encoders = list; this.caps = { ...this.caps, encoders: list }; });
    return [];
  }

  private onMainEvent(ev: MainEvent): void {
    if (ev.type === "job") this.emitPublic("job", ev.job);
    else if (ev.type === "log") {
      if (ev.level === "warn") console.warn(`[engine/main] ${ev.message}`);
    }
  }

  private async readText(path: string): Promise<string> {
    const r = await fetch(mediaUrl(path));
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.text();
  }

  getCapabilities(): EngineCapabilities {
    return { ...this.caps, encoders: this.encoders.length ? this.encoders : this.caps.encoders };
  }

  /* ------------------------------ project ------------------------------ */

  setProject(project: Project): void {
    if (project === this.project) return;
    this.project = project;
    this.media.syncProject(project);
    this.scenes?.setProject(project);
    if (!this.activeSeqId || !project.sequences.some((s) => s.id === this.activeSeqId)) this.activeSeqId = project.activeSequenceId;
    this.applyActiveSequence();
  }

  setActiveSequence(sequenceId: Id): void {
    this.activeSeqId = sequenceId;
    this.applyActiveSequence();
  }

  private applyActiveSequence(): void {
    if (!this.player || !this.project) return;
    const seq = this.project.sequences.find((s) => s.id === this.activeSeqId) ?? this.project.sequences[0] ?? null;
    const same = seq === this.player.sequence;
    this.player.setSequence(seq);
    // A nested sequence may have changed even though this one didn't: redraw if it uses any.
    if (same && seq && [...seq.videoTracks, ...seq.audioTracks].some((t) => t.clips.some((c) => c.type === "sequence"))) this.player.invalidate(true);
  }

  /* ------------------------------- media ------------------------------- */

  importFile(path: string): Promise<MediaAsset> {
    return this.media.importFile(path, (p) => this.inspectModel(p));
  }

  relink(mediaId: Id, newPath: string): Promise<MediaAsset> {
    return this.media.relink(mediaId, newPath, (p) => this.inspectModel(p));
  }

  private async inspectModel(path: string): Promise<MediaAsset["model"]> {
    if (!this.scenes && this.initPromise) await this.initPromise.catch(() => undefined);
    if (!this.scenes) throw new Error("3D import is unavailable in this session");
    const job = this.media.localJob("import", `Reading 3D model ${path.split(/[\\/]/).pop() ?? path}`);
    try {
      const info = await this.scenes.inspectModel(path);
      job.done();
      return info;
    } catch (e) {
      job.fail(e);
      throw e;
    }
  }

  getThumbnail(mediaId: Id, sourceTime: Flicks, height: number): Promise<ImageBitmap> {
    return this.media.thumbnail(mediaId, sourceTime, height, (a, w, h) => this.modelPoster(a, w, h));
  }

  async renderModelPoster(mediaId: Id, width: number, height: number, opts?: { framing?: "object" | "map" }): Promise<ImageBitmap> {
    const asset = this.project?.media.find((m) => m.id === mediaId) ?? this.media.asset(mediaId);
    if (!asset) throw new Error("Unknown media");
    if (!this.scenes) throw new Error("3D isn't available");
    return this.scenes.modelPoster(asset, width, height, opts);
  }

  async modelMotion(mediaId: Id, opts?: { clipName?: string; fps?: number }): Promise<ModelMotion | null> {
    const asset = this.project?.media.find((m) => m.id === mediaId) ?? this.media.asset(mediaId);
    if (!asset || !this.scenes) return null;
    return this.scenes.modelMotion(asset, opts);
  }

  private async modelPoster(asset: MediaAsset, w: number, h: number): Promise<ImageBitmap> {
    if (this.scenes) {
      try { return await this.scenes.modelPoster(asset, w, h); } catch { /* fall through */ }
    }
    return this.media.placeholder(w, h, asset.name);
  }

  getWaveform(mediaId: Id, bucketsPerSecond: number): Promise<Float32Array> {
    return this.media.waveform(mediaId, bucketsPerSecond);
  }

  getAudioSamples(mediaId: Id, start: Flicks, end: Flicks, opts?: { sampleRate?: number }): Promise<Float32Array> {
    return this.media.audioSamples(mediaId, flicksToSeconds(start), flicksToSeconds(end), opts?.sampleRate ?? 16000);
  }

  generateProxy(mediaId: Id, scale: 0.5 | 0.25): Promise<void> {
    return this.media.generateProxy(mediaId, scale);
  }

  setUseProxies(on: boolean): void {
    this.media.setUseProxies(on);
  }

  /* ----------------------------- transport ----------------------------- */

  play(): void { this.player?.play(); }
  pause(): void { this.player?.pause(); }
  seek(t: Flicks): Promise<void> { return this.player ? this.player.seek(t) : Promise.resolve(); }
  setRate(rate: number): void { this.player?.setRate(rate); }
  setLoop(range: { start: Flicks; end: Flicks } | null): void { this.player?.setLoop(range); }
  stepFrames(n: number): Promise<void> { return this.player ? this.player.stepFrames(n) : Promise.resolve(); }
  getTime(): Flicks { return this.player?.time ?? 0; }
  getState(): PlaybackState { return this.player?.state ?? "stopped"; }

  setPreviewQuality(q: "full" | "half" | "quarter" | "auto"): void {
    this.quality = q;
    this.player?.setQuality(q);
  }

  setHdrPreview(on: boolean): boolean {
    this.hdrPreview = on;
    return this.player ? this.player.setHdrPreview(on) : false;
  }

  resizeProgram(width: number, height: number, devicePixelRatio: number): void {
    if (this.player) this.player.resize(width, height, devicePixelRatio);
    else this.pendingResize = [width, height, devicePixelRatio];
  }

  setMasterVolume(gain: number): void {
    this.masterVolume = Math.max(0, Number.isFinite(gain) ? gain : 1);
    this.audio?.setMasterVolume(this.masterVolume);
  }

  async renderFrame(t: Flicks, opts?: { width?: number; height?: number }): Promise<ImageBitmap> {
    await this.ready();
    const seq = this.player?.sequence;
    const comp = this.comp;
    if (!seq || !comp || !this.offline) throw new Error("No sequence to render");
    const W = Math.max(1, Math.round(opts?.width ?? seq.settings.width));
    const H = Math.max(1, Math.round(opts?.height ?? (opts?.width ? (opts.width * seq.settings.height) / seq.settings.width : seq.settings.height)));
    const scale = Math.min(1, Math.max(W / seq.settings.width, H / seq.settings.height), comp.maxTextureSize / seq.settings.width, comp.maxTextureSize / seq.settings.height);
    return this.offline.renderThen(seq, t, scale, () => comp.toBitmap("offline", W, H, previewOutput(seq)));
  }

  async renderAudio(start: Flicks, end: Flicks, opts?: { sampleRate?: number; onProgress?: (fraction: number) => void }): Promise<Float32Array> {
    await this.ready();
    const seq = this.player?.sequence;
    const audio = this.audio;
    if (!seq || !audio) throw new Error("No sequence audio to render");
    const src = audio.sampleRate, dst = opts?.sampleRate ?? 16000;
    const total = Math.max(0, Math.round(((end - start) / FLICKS_PER_SECOND) * src));
    const mono = new Float32Array(total);
    let at = 0;
    await audio.mixRange(seq, start, end, (l, r, n) => {
      for (let i = 0; i < n && at < total; i++) mono[at++] = (l[i]! + r[i]!) * 0.5;
      opts?.onProgress?.(at / Math.max(1, total));
    }, () => false);
    return resampleMono(mono, src, dst);
  }

  getSourceFrame(mediaId: Id, sourceTime: Flicks, opts?: { maxHeight?: number }): Promise<ImageBitmap> {
    // Serialised: the tracker walks frames in order, and one decoder serves it best.
    const job = this.trackQueue.then(() => this.sourceFrameNow(mediaId, sourceTime, opts?.maxHeight));
    this.trackQueue = job.catch(() => undefined);
    return job;
  }

  private async sourceFrameNow(mediaId: Id, sourceTime: Flicks, maxHeight?: number): Promise<ImageBitmap> {
    const asset = this.media.asset(mediaId);
    if (!asset || asset.offline) throw new Error("That media is offline");
    let src: CanvasImageSource, w: number, h: number, rotation = 0;
    let frame: VideoFrame | null = null;
    if (asset.kind === "image") {
      const img = await this.media.imageBitmap(mediaId);
      if (!img) throw new Error(`Can't read ${asset.name}`);
      src = img; w = img.width; h = img.height;
    } else if (asset.kind === "video") {
      this.trackPool ??= new SourcePool(this.media, "offline", 2, () => undefined, (id, e) => {
        this.emitPublic("warning", { code: "decode-error", message: `Decoding ${this.media.asset(id)?.name ?? "a clip"} failed while tracking: ${e.message}`, mediaId: id });
      });
      const clip = { id: "__source-frame", mediaId } as MediaClip;
      const fd = asset.video ? (FLICKS_PER_SECOND * asset.video.fps.den) / asset.video.fps.num : 0;
      const t = Math.max(0, Math.min(sourceTime, Math.max(0, asset.duration - fd)));
      // Codecs this machine can't decode get an optimized copy first (can take a while).
      if (!(await this.media.whenDecodable(mediaId))) throw new Error(`Can't decode ${asset.name}`);
      const d = await this.trackPool.exact(clip, t);
      if (!d) throw new Error(`Can't decode ${asset.name}`);
      frame = d.frame;
      src = frame; w = frame.displayWidth; h = frame.displayHeight;
      const r = asset.video?.rotation ?? 0;
      rotation = r === 90 || r === 180 || r === 270 ? r : 0;
    } else {
      throw new Error("Only video and image media have frames");
    }
    const dw0 = rotation % 180 ? h : w, dh0 = rotation % 180 ? w : h;
    const k = maxHeight && maxHeight > 0 ? Math.min(1, maxHeight / dh0) : 1;
    const dw = Math.max(1, Math.round(dw0 * k)), dh = Math.max(1, Math.round(dh0 * k));
    const c = new OffscreenCanvas(dw, dh);
    const g = c.getContext("2d");
    if (!g) throw new Error("No 2D canvas");
    g.imageSmoothingQuality = "high";
    // Same orientation as the compositor (clockwise rotation of the coded picture).
    if (rotation === 90) { g.translate(dw, 0); g.rotate(Math.PI / 2); }
    else if (rotation === 180) { g.translate(dw, dh); g.rotate(Math.PI); }
    else if (rotation === 270) { g.translate(0, dh); g.rotate(-Math.PI / 2); }
    g.drawImage(src, 0, 0, rotation % 180 ? dh : dw, rotation % 180 ? dw : dh);
    this.trackPool?.sweep(new Set([`__source-frame|${mediaId}`]), 30_000);
    return c.transferToImageBitmap();
  }

  async getScopes(kinds: ("waveform" | "vectorscope" | "histogram" | "parade")[]): Promise<Record<string, ImageBitmap>> {
    const comp = this.comp;
    const seq = this.player?.sequence;
    if (!comp || !seq || !comp.hasProgramFrame() || kinds.length === 0) return blankScopes(kinds as ScopeKind[]);
    const w = 384;
    const h = Math.max(16, Math.round((w * seq.settings.height) / seq.settings.width));
    const px = await comp.readPixels("program", w, h, previewOutput(seq));
    return drawScopes(accumulateScopes(px, w, h, kinds as ScopeKind[]), h);
  }

  /* --------------------------- source monitor --------------------------- */

  async openSource(canvas: HTMLCanvasElement, mediaId: Id): Promise<SourcePlayer> {
    await this.ready();
    const asset = this.media.asset(mediaId) ?? this.project?.media.find((m) => m.id === mediaId);
    if (!asset) throw new Error("That media isn't in the project");
    const m = await SourceMonitor.open(canvas, asset, this.media, this.audio, (a, w, h) => this.modelPoster(a, w, h));
    this.sources.add(m);
    const dispose = m.dispose.bind(m);
    m.dispose = () => { this.sources.delete(m); dispose(); };
    return m;
  }

  /* --------------------------------- 3D --------------------------------- */

  async createSceneViewport(canvas: HTMLCanvasElement, sceneId: Id): Promise<SceneViewport> {
    await this.ready();
    if (!this.scenes) throw new Error("3D scenes are unavailable (WebGL2 is required)");
    return this.scenes.createViewport(canvas, sceneId);
  }

  async renderSceneThumbnail(sceneId: Id, t: Flicks, width: number, height: number): Promise<ImageBitmap> {
    await this.ready();
    if (!this.scenes) return this.media.placeholder(width, height, "3D scene");
    return this.scenes.renderThumbnail(sceneId, t, width, height);
  }

  /* ----------------------------- registries ----------------------------- */

  listEffects(): EffectDescriptor[] {
    return [...VIDEO_EFFECTS.map((e) => e.descriptor), ...AUDIO_EFFECTS];
  }

  listTransitions(): TransitionDescriptor[] {
    return TRANSITIONS.map((t) => t.descriptor);
  }

  listExportPresets(): ExportPreset[] {
    return EXPORT_PRESETS;
  }

  async listFonts(): Promise<string[]> {
    if (this.bridge) {
      try {
        const fonts = await this.bridge.invoke("apex-engine:fonts");
        if (fonts.length) return fonts;
      } catch { /* fall back */ }
    }
    return ["Arial", "Helvetica", "Times New Roman", "Courier New", "Georgia", "Verdana", "Segoe UI", "Roboto", "Noto Sans", "DejaVu Sans"];
  }

  /* ------------------------------- export ------------------------------- */

  startExport(job: ExportJob, onProgress: (p: ExportProgress) => void): ExportHandle {
    if (!this.exportFn) {
      const err = Promise.reject(new Error(this.initPromise ? "Export is unavailable in this session" : "The engine isn't initialised yet"));
      err.catch(() => undefined);
      return { done: err, cancel: () => undefined };
    }
    return this.exportFn(job, onProgress);
  }

  /* ------------------------------- events ------------------------------- */

  on<K extends keyof EngineEvents>(event: K, cb: EngineEvents[K]): () => void {
    return this.emitter.on(event, cb);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const s of [...this.sources]) s.dispose();
    this.player?.dispose();
    this.offline?.release();
    this.trackPool?.closeAll();
    this.audio?.dispose();
    this.scenes?.dispose();
    this.media.dispose();
    this.comp?.dispose();
    this.unsubBridge?.();
    this.emitter.clear();
  }

  private async ready(): Promise<void> {
    if (!this.initPromise) throw new Error("Call init() first");
    await this.initPromise;
  }
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));



/** Band-limited resample (box low-pass over the decimation window, then linear interpolation). */
export function resampleMono(x: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return x;
  const ratio = from / to, n = Math.floor(x.length / ratio), out = new Float32Array(n);
  const w = Math.max(1, Math.round(ratio));
  // Prefix sums make the moving average O(1) per output sample.
  const ps = new Float64Array(x.length + 1);
  for (let i = 0; i < x.length; i++) ps[i + 1] = ps[i]! + x[i]!;
  for (let i = 0; i < n; i++) {
    const c = i * ratio, a = Math.max(0, Math.floor(c - w / 2)), b = Math.min(x.length, a + w);
    out[i] = (ps[b]! - ps[a]!) / Math.max(1, b - a);
  }
  return out;
}
