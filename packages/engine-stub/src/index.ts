/**
 * STUB ENGINE — lets the UI run before the real engine exists.
 * Canvas2D preview using <video>/<img> elements; no effects, no audio, no 3D.
 * The real engine (packages/engine) replaces all of this.
 */
import {
  type CreateEngine, type Engine, type EngineEvents, type Project, type MediaAsset, type Id,
  type Flicks, type PlaybackState, type EffectDescriptor, type TransitionDescriptor, type ExportPreset,
  type SceneViewport, type SourcePlayer, type Model3DFormat, type MediaKind, type ExportJob, type ExportProgress, type Clip,
  FLICKS_PER_SECOND, secondsToFlicks, flicksToSeconds, frameDuration, evaluate,
} from "@apex/contract";

type Listeners = { [K in keyof EngineEvents]: Set<EngineEvents[K]> };

const EXT: Record<MediaKind, string[]> = {
  video: ["mp4", "mov", "mkv", "webm", "m4v", "avi", "mxf", "mts", "m2ts"],
  audio: ["mp3", "wav", "m4a", "aac", "flac", "ogg", "opus", "aiff"],
  image: ["png", "jpg", "jpeg", "webp", "gif", "bmp", "tif", "tiff", "exr", "hdr", "svg"],
  model3d: ["stl", "obj", "fbx", "gltf", "glb", "ply", "3mf", "dae", "usdz", "3ds", "step", "stp", "iges", "igs", "vrm", "vox", "amf", "bvh"],
};

const kindOf = (path: string): MediaKind | null => {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  for (const k of Object.keys(EXT) as MediaKind[]) if (EXT[k].includes(ext)) return k;
  return null;
};

const uid = () => Math.random().toString(36).slice(2, 12);
const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;
const mediaUrl = (p: string) => (typeof window !== "undefined" && window.apex ? window.apex.mediaUrl(p) : p);

const num = (key: string, label: string, def: number, min: number, max: number, extra: Partial<EffectDescriptor["params"][number]> = {}) =>
  ({ key, label, type: "number" as const, default: def, min, max, animatable: true, ...extra });

const EFFECTS: EffectDescriptor[] = [
  { type: "color.basic", label: "Basic Correction", category: "Color", appliesTo: ["video"], params: [
    num("exposure", "Exposure", 0, -5, 5, { step: 0.01, unit: "EV" }),
    num("contrast", "Contrast", 0, -100, 100),
    num("highlights", "Highlights", 0, -100, 100),
    num("shadows", "Shadows", 0, -100, 100),
    num("temperature", "Temperature", 0, -100, 100),
    num("tint", "Tint", 0, -100, 100),
    num("saturation", "Saturation", 100, 0, 200, { unit: "%" }),
  ] },
  { type: "color.lift-gamma-gain", label: "Lift / Gamma / Gain", category: "Color", appliesTo: ["video"], params: [
    { key: "lift", label: "Lift", type: "color", default: [0, 0, 0, 1], animatable: true },
    { key: "gamma", label: "Gamma", type: "color", default: [0, 0, 0, 1], animatable: true },
    { key: "gain", label: "Gain", type: "color", default: [0, 0, 0, 1], animatable: true },
  ] },
  { type: "color.lut", label: "LUT", category: "Color", appliesTo: ["video"], params: [
    { key: "path", label: "LUT file (.cube)", type: "string", default: "", animatable: false },
    num("intensity", "Intensity", 100, 0, 100, { unit: "%" }),
  ] },
  { type: "blur.gaussian", label: "Gaussian Blur", category: "Blur & Sharpen", appliesTo: ["video"], params: [num("radius", "Radius", 10, 0, 500, { softMax: 100, unit: "px" })] },
  { type: "blur.sharpen", label: "Sharpen", category: "Blur & Sharpen", appliesTo: ["video"], params: [num("amount", "Amount", 50, 0, 500)] },
  { type: "key.chroma", label: "Chroma Key", category: "Keying", appliesTo: ["video"], params: [
    { key: "keyColor", label: "Key color", type: "color", default: [0, 1, 0, 1], animatable: false },
    num("tolerance", "Tolerance", 30, 0, 100), num("softness", "Softness", 10, 0, 100), num("spill", "Spill suppression", 50, 0, 100),
  ] },
  { type: "stylize.vignette", label: "Vignette", category: "Stylize", appliesTo: ["video"], params: [num("amount", "Amount", 30, 0, 100), num("feather", "Feather", 50, 0, 100)] },
  { type: "stylize.film-grain", label: "Film Grain", category: "Stylize", appliesTo: ["video"], params: [num("amount", "Amount", 20, 0, 100), num("size", "Size", 1, 0.5, 4, { step: 0.1 })] },
  { type: "audio.eq3", label: "3-Band EQ", category: "Audio", appliesTo: ["audio"], params: [num("low", "Low", 0, -24, 24, { unit: "dB" }), num("mid", "Mid", 0, -24, 24, { unit: "dB" }), num("high", "High", 0, -24, 24, { unit: "dB" })] },
  { type: "audio.compressor", label: "Compressor", category: "Audio", appliesTo: ["audio"], params: [num("threshold", "Threshold", -18, -60, 0, { unit: "dB" }), num("ratio", "Ratio", 4, 1, 20), num("attack", "Attack", 10, 0.1, 200, { unit: "ms" }), num("release", "Release", 100, 5, 2000, { unit: "ms" })] },
];

const half = secondsToFlicks(0.5);
const TRANSITIONS: TransitionDescriptor[] = [
  { type: "dissolve.cross", label: "Cross Dissolve", category: "Dissolve", appliesTo: ["video"], defaultDuration: half, params: [] },
  { type: "dissolve.dip-black", label: "Dip to Black", category: "Dissolve", appliesTo: ["video"], defaultDuration: half, params: [] },
  { type: "dissolve.dip-white", label: "Dip to White", category: "Dissolve", appliesTo: ["video"], defaultDuration: half, params: [] },
  { type: "wipe.linear", label: "Linear Wipe", category: "Wipe", appliesTo: ["video"], defaultDuration: half, params: [num("angle", "Angle", 0, -180, 180, { unit: "°" }), num("feather", "Feather", 10, 0, 100)] },
  { type: "slide.push", label: "Push", category: "Slide", appliesTo: ["video"], defaultDuration: half, params: [] },
  { type: "zoom.cross", label: "Cross Zoom", category: "Zoom", appliesTo: ["video"], defaultDuration: half, params: [] },
  { type: "audio.crossfade", label: "Constant Power", category: "Audio", appliesTo: ["audio"], defaultDuration: half, params: [] },
];

const PRESETS: ExportPreset[] = [
  { id: "yt-4k120-hevc", label: "YouTube 4K 120fps — HEVC (NVENC)", job: { video: { encoderId: "hevc_nvenc", container: "mp4", width: 3840, height: 2160, fps: { num: 120, den: 1 }, rateControl: { mode: "vbr", bitrateKbps: 120000, maxBitrateKbps: 160000 }, tenBit: false, preset: "quality", keyframeIntervalSec: 1, colorSpace: "rec709" }, audio: { codec: "aac", bitrateKbps: 320, sampleRate: 48000, channels: 2 }, useProxies: false, temporalSamples: 1 } },
  { id: "4k60-h264", label: "4K 60fps — H.264 (NVENC)", job: { video: { encoderId: "h264_nvenc", container: "mp4", width: 3840, height: 2160, fps: { num: 60, den: 1 }, rateControl: { mode: "vbr", bitrateKbps: 80000 }, tenBit: false, preset: "quality", keyframeIntervalSec: 1, colorSpace: "rec709" }, audio: { codec: "aac", bitrateKbps: 320, sampleRate: 48000, channels: 2 }, useProxies: false, temporalSamples: 1 } },
  { id: "1080p60-h264", label: "1080p 60fps — H.264 (NVENC)", job: { video: { encoderId: "h264_nvenc", container: "mp4", width: 1920, height: 1080, fps: { num: 60, den: 1 }, rateControl: { mode: "vbr", bitrateKbps: 24000 }, tenBit: false, preset: "quality", keyframeIntervalSec: 1, colorSpace: "rec709" }, audio: { codec: "aac", bitrateKbps: 256, sampleRate: 48000, channels: 2 }, useProxies: false, temporalSamples: 1 } },
  { id: "4k-av1", label: "4K — AV1 (NVENC), smallest files", job: { video: { encoderId: "av1_nvenc", container: "mp4", width: 3840, height: 2160, fps: { num: 60, den: 1 }, rateControl: { mode: "cq", quality: 28 }, tenBit: true, preset: "quality", keyframeIntervalSec: 2, colorSpace: "rec709" }, audio: { codec: "opus", bitrateKbps: 192, sampleRate: 48000, channels: 2 }, useProxies: false, temporalSamples: 1 } },
  { id: "prores-422hq", label: "ProRes 422 HQ (master)", job: { video: { encoderId: "prores_ks", container: "mov", width: 3840, height: 2160, fps: { num: 60, den: 1 }, rateControl: { mode: "cq", quality: 3 }, profile: "hq", tenBit: true, preset: "best", keyframeIntervalSec: 1, colorSpace: "rec709" }, audio: { codec: "pcm_s24le", bitrateKbps: 2304, sampleRate: 48000, channels: 2 }, useProxies: false, temporalSamples: 1 } },
];

class StubEngine implements Engine {
  private listeners: Listeners = { time: new Set(), state: new Set(), stats: new Set(), meters: new Set(), warning: new Set(), error: new Set(), job: new Set() };
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private project: Project | null = null;
  private seqId: Id | null = null;
  private time: Flicks = 0;
  private rate = 0;
  private state: PlaybackState = "stopped";
  private raf = 0;
  private lastTs = 0;
  private loop: { start: Flicks; end: Flicks } | null = null;
  private videos = new Map<Id, HTMLVideoElement>();
  private images = new Map<Id, HTMLImageElement>();
  private frames = 0;
  private statsTimer = 0;

  async init(opts: { programCanvas: HTMLCanvasElement }) {
    this.canvas = opts.programCanvas;
    this.ctx = this.canvas.getContext("2d");
    this.statsTimer = window.setInterval(() => {
      this.emit("stats", { fps: this.frames, droppedFrames: 0, decodeMsAvg: 0, renderMsAvg: 0, previewScale: 1 });
      this.frames = 0;
    }, 1000);
    this.draw();
  }

  getCapabilities() {
    return {
      gpuName: "Stub engine (no GPU)", renderBackend: "webgl2" as const, hardwareDecode: [], encoders: [],
      importExtensions: { video: EXT.video, audio: EXT.audio, image: EXT.image, model3d: EXT.model3d },
      model3dFormats: ["stl", "obj", "fbx", "gltf", "glb", "ply", "3mf", "dae", "usdz", "3ds", "step", "iges", "vrm", "vox", "amf", "bvh"] as Model3DFormat[],
      maxPreviewResolution: { width: 3840, height: 2160 },
    };
  }

  setProject(p: Project) { this.project = p; if (!this.seqId) this.seqId = p.activeSequenceId; if (this.state !== "playing") this.draw(); }
  setActiveSequence(id: Id) { this.seqId = id; this.draw(); }

  async importFile(path: string): Promise<MediaAsset> {
    const kind = kindOf(path);
    if (!kind) throw new Error(`Unsupported file type: ${baseName(path)}`);
    const id = uid();
    const asset: MediaAsset = { id, kind, name: baseName(path), path, sizeBytes: 0, duration: 0, importedAt: new Date().toISOString() };
    if (kind === "video" || kind === "audio") {
      const el = document.createElement(kind === "video" ? "video" : "audio") as HTMLVideoElement;
      el.preload = "auto"; el.muted = true; el.src = mediaUrl(path);
      await new Promise<void>((res, rej) => { el.onloadedmetadata = () => res(); el.onerror = () => rej(new Error(`Can't read ${asset.name} (stub engine uses the browser decoder)`)); });
      asset.duration = secondsToFlicks(el.duration || 0);
      if (kind === "video") {
        asset.video = { codec: "unknown", width: el.videoWidth, height: el.videoHeight, fps: { num: 30, den: 1 }, pixelFormat: "yuv420p", bitDepth: 8 };
        asset.audio = { codec: "unknown", sampleRate: 48000, channels: 2 };
        this.videos.set(id, el);
      } else {
        asset.audio = { codec: "unknown", sampleRate: 48000, channels: 2 };
      }
    } else if (kind === "image") {
      const img = new Image(); img.src = mediaUrl(path);
      await img.decode().catch(() => undefined);
      asset.video = { codec: "image", width: img.naturalWidth || 1920, height: img.naturalHeight || 1080, fps: { num: 30, den: 1 }, pixelFormat: "rgba", bitDepth: 8 };
      this.images.set(id, img);
    } else {
      const ext = (path.split(".").pop() ?? "").toLowerCase();
      const format = (ext === "stp" ? "step" : ext === "igs" ? "iges" : ext) as Model3DFormat;
      asset.model = { format, meshCount: 1, triangleCount: 0, materialCount: 1, bounds: { min: [-1, -1, -1], max: [1, 1, 1] }, animations: [], hasSkeleton: false, parts: [] };
    }
    return asset;
  }

  async relink(mediaId: Id, newPath: string) { const a = await this.importFile(newPath); this.videos.delete(a.id); return { ...a, id: mediaId }; }

  async getThumbnail(mediaId: Id, sourceTime: Flicks, height: number): Promise<ImageBitmap> {
    const h = Math.max(8, Math.round(height)); const w = Math.round(h * 16 / 9);
    const c = new OffscreenCanvas(w, h); const g = c.getContext("2d")!;
    const img = this.images.get(mediaId);
    const vid = this.videos.get(mediaId);
    if (img) g.drawImage(img, 0, 0, w, h);
    else if (vid) {
      const v = vid.cloneNode() as HTMLVideoElement; v.muted = true;
      await new Promise<void>((r) => { v.onloadeddata = () => r(); v.onerror = () => r(); });
      v.currentTime = flicksToSeconds(sourceTime);
      await new Promise<void>((r) => { v.onseeked = () => r(); setTimeout(r, 1500); });
      try { g.drawImage(v, 0, 0, w, h); } catch { /* ignore */ }
      v.removeAttribute("src"); v.load();
    } else { g.fillStyle = "#262626"; g.fillRect(0, 0, w, h); }
    return c.transferToImageBitmap();
  }

  async getSourceFrame(mediaId: Id, sourceTime: Flicks, opts?: { maxHeight?: number }): Promise<ImageBitmap> {
    const asset = this.project?.media.find((m) => m.id === mediaId);
    const sw = asset?.video?.width ?? 1280, sh = asset?.video?.height ?? 720;
    const k = opts?.maxHeight ? Math.min(1, opts.maxHeight / sh) : 1;
    const h = Math.max(8, Math.round(sh * k)), w = Math.max(8, Math.round(sw * k));
    // The stub's thumbnail path is the closest it has to a decoded frame.
    const bmp = await this.getThumbnail(mediaId, sourceTime, h);
    const c = new OffscreenCanvas(w, h); c.getContext("2d")!.drawImage(bmp, 0, 0, w, h);
    return c.transferToImageBitmap();
  }

  async getWaveform(mediaId: Id, bucketsPerSecond: number) {
    const asset = this.project?.media.find((m) => m.id === mediaId);
    const n = Math.max(1, Math.ceil(flicksToSeconds(asset?.duration ?? 0) * bucketsPerSecond));
    const out = new Float32Array(n * 2);
    let seed = mediaId.split("").reduce((a, c) => a + c.charCodeAt(0), 0);
    for (let i = 0; i < n; i++) {
      seed = (seed * 9301 + 49297) % 233280;
      const amp = 0.2 + 0.6 * Math.abs(Math.sin(i / 23)) * (seed / 233280);
      out[i * 2] = -amp; out[i * 2 + 1] = amp;
    }
    return out;
  }

  async generateProxy() { /* not in stub */ }
  setUseProxies() { /* not in stub */ }

  play() { if (this.rate === 0) this.rate = 1; this.setState("playing"); this.lastTs = performance.now(); cancelAnimationFrame(this.raf); this.raf = requestAnimationFrame(this.tick); }
  pause() { this.rate = 0; cancelAnimationFrame(this.raf); this.setState("paused"); this.syncVideos(false); }
  setRate(r: number) { this.rate = r; if (r === 0) this.pause(); else this.play(); }
  async seek(t: Flicks) { this.time = Math.max(0, Math.min(t, this.seqDuration())); this.emit("time", this.time); this.draw(); }
  setLoop(r: { start: Flicks; end: Flicks } | null) { this.loop = r; }
  async stepFrames(n: number) { const seq = this.seq(); if (seq) await this.seek(this.time + n * frameDuration(seq.settings.fps)); }
  getTime() { return this.time; }
  getState() { return this.state; }
  setPreviewQuality() { /* stub */ }
  resizeProgram(w: number, h: number, dpr: number) {
    if (!this.canvas) return;
    this.canvas.width = Math.max(1, Math.round(w * dpr)); this.canvas.height = Math.max(1, Math.round(h * dpr)); this.draw();
  }
  setMasterVolume() { /* stub */ }

  async renderFrame(t: Flicks, opts?: { width?: number; height?: number }) {
    const seq = this.seq();
    const w = opts?.width ?? seq?.settings.width ?? 1920, h = opts?.height ?? seq?.settings.height ?? 1080;
    const c = new OffscreenCanvas(w, h); const g = c.getContext("2d")!;
    this.paint(g as unknown as CanvasRenderingContext2D, w, h, t);
    return c.transferToImageBitmap();
  }
  async getScopes() { return {}; }
  async renderAudio(start: Flicks, end: Flicks, opts?: { sampleRate?: number }) {
    return new Float32Array(Math.max(0, Math.round(((end - start) / 705_600_000) * (opts?.sampleRate ?? 16000))));
  }

  async openSource(canvas: HTMLCanvasElement, mediaId: Id): Promise<SourcePlayer> {
    const g = canvas.getContext("2d")!;
    const asset = this.project?.media.find((m) => m.id === mediaId);
    const v = document.createElement("video"); v.muted = false;
    if (asset && (asset.kind === "video" || asset.kind === "audio")) v.src = mediaUrl(asset.path);
    const img = this.images.get(mediaId);
    const listeners = new Set<(t: Flicks) => void>();
    let raf = 0;
    const draw = () => {
      g.fillStyle = "#000"; g.fillRect(0, 0, canvas.width, canvas.height);
      const src: CanvasImageSource | null = img ?? (v.videoWidth ? v : null);
      if (src) {
        const sw = img ? img.naturalWidth : v.videoWidth, sh = img ? img.naturalHeight : v.videoHeight;
        const s = Math.min(canvas.width / sw, canvas.height / sh);
        g.drawImage(src, (canvas.width - sw * s) / 2, (canvas.height - sh * s) / 2, sw * s, sh * s);
      } else {
        g.fillStyle = "#666"; g.font = `${14 * devicePixelRatio}px sans-serif`; g.textAlign = "center";
        g.fillText(asset?.name ?? "", canvas.width / 2, canvas.height / 2);
      }
      const t = secondsToFlicks(v.currentTime || 0);
      listeners.forEach((cb) => cb(t));
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return {
      play: () => { void v.play().catch(() => undefined); },
      pause: () => v.pause(),
      seek: async (t) => { v.currentTime = flicksToSeconds(t); },
      setRate: (r) => { if (r === 0) v.pause(); else { v.playbackRate = Math.abs(r); void v.play().catch(() => undefined); } },
      getTime: () => secondsToFlicks(v.currentTime || 0),
      onTime: (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
      resize: (w, h, dpr) => { canvas.width = Math.max(1, w * dpr); canvas.height = Math.max(1, h * dpr); },
      dispose: () => { cancelAnimationFrame(raf); v.pause(); v.removeAttribute("src"); v.load(); },
    };
  }

  async createSceneViewport(canvas: HTMLCanvasElement, sceneId: Id): Promise<SceneViewport> {
    const g = canvas.getContext("2d")!;
    let sel: Id[] = [];
    const render = () => {
      g.fillStyle = "#141414"; g.fillRect(0, 0, canvas.width, canvas.height);
      g.strokeStyle = "#262626"; g.lineWidth = 1;
      for (let x = 0; x < canvas.width; x += 40) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, canvas.height); g.stroke(); }
      for (let y = 0; y < canvas.height; y += 40) { g.beginPath(); g.moveTo(0, y); g.lineTo(canvas.width, y); g.stroke(); }
      const scene = this.project?.scenes.find((s) => s.id === sceneId);
      g.fillStyle = "#8a8a8a"; g.font = `${13 * devicePixelRatio}px sans-serif`; g.textAlign = "center";
      g.fillText(`3D viewport (stub engine) — ${scene?.objects.length ?? 0} objects, ${sel.length} selected`, canvas.width / 2, canvas.height / 2);
    };
    render();
    return {
      setTime: () => render(), setViewCamera: () => render(), setShading: () => render(), setGrid: () => render(),
      frameObjects: () => undefined, setSelection: (ids) => { sel = ids; render(); }, setGizmo: () => undefined, setSnap: () => undefined,
      pick: () => null,
      getEditorCameraTransform: () => ({ position: [4, 3, 6], rotation: [-20, 35, 0], focalLengthMm: 35 }),
      getWorldPose: () => null,
      onTransform: () => () => undefined, onSelect: () => () => undefined,
      resize: (w, h, dpr) => { canvas.width = Math.max(1, w * dpr); canvas.height = Math.max(1, h * dpr); render(); },
      dispose: () => undefined,
    };
  }

  async renderSceneThumbnail(_s: Id, _t: Flicks, w: number, h: number) {
    const c = new OffscreenCanvas(w, h); const g = c.getContext("2d")!;
    const grd = g.createLinearGradient(0, 0, 0, h); grd.addColorStop(0, "#3a3a3a"); grd.addColorStop(1, "#1a1a1a");
    g.fillStyle = grd; g.fillRect(0, 0, w, h);
    return c.transferToImageBitmap();
  }

  listEffects() { return EFFECTS; }
  listTransitions() { return TRANSITIONS; }
  listExportPresets() { return PRESETS; }
  async listFonts() { return ["Inter", "Arial", "Segoe UI", "Roboto", "Montserrat", "Bebas Neue", "Georgia", "Consolas", "Impact"]; }

  startExport(job: ExportJob, onProgress: (p: ExportProgress) => void) {
    const fps = job.video?.fps ?? { num: 30, den: 1 };
    const total = Math.max(1, Math.round((job.range.end - job.range.start) / frameDuration(fps)));
    let done = 0; let cancelled = false; const t0 = performance.now();
    const p = new Promise<{ outputPath: string; durationSec: number; sizeBytes: number }>((resolve, reject) => {
      const step = () => {
        if (cancelled) { reject(new Error("Export cancelled")); return; }
        done = Math.min(total, done + Math.ceil(total / 120));
        const el = (performance.now() - t0) / 1000;
        onProgress({ framesDone: done, framesTotal: total, fps: done / Math.max(el, 0.001), etaSec: ((total - done) * el) / Math.max(done, 1), phase: done >= total ? "done" : "rendering" });
        if (done >= total) resolve({ outputPath: job.outputPath, durationSec: flicksToSeconds(job.range.end - job.range.start), sizeBytes: 0 });
        else setTimeout(step, 30);
      };
      setTimeout(step, 30);
    });
    return { done: p, cancel: () => { cancelled = true; } };
  }

  on<K extends keyof EngineEvents>(event: K, cb: EngineEvents[K]) { (this.listeners[event] as Set<EngineEvents[K]>).add(cb); return () => { (this.listeners[event] as Set<EngineEvents[K]>).delete(cb); }; }

  dispose() { cancelAnimationFrame(this.raf); clearInterval(this.statsTimer); this.videos.forEach((v) => { v.removeAttribute("src"); v.load(); }); }

  /* ---- internals ---- */

  private emit<K extends keyof EngineEvents>(event: K, ...args: Parameters<EngineEvents[K]>) {
    (this.listeners[event] as Set<(...a: Parameters<EngineEvents[K]>) => void>).forEach((cb) => { try { cb(...args); } catch (e) { console.error(e); } });
  }
  private setState(s: PlaybackState) { if (s !== this.state) { this.state = s; this.emit("state", s); } }
  private seq() { return this.project?.sequences.find((s) => s.id === (this.seqId ?? this.project?.activeSequenceId)) ?? null; }
  private seqDuration(): Flicks {
    const seq = this.seq(); if (!seq) return 0;
    let end = 0;
    for (const tr of [...seq.videoTracks, ...seq.audioTracks]) for (const c of tr.clips) end = Math.max(end, c.start + c.duration);
    return end;
  }

  private tick = (ts: number) => {
    const dt = (ts - this.lastTs) / 1000; this.lastTs = ts;
    let t = this.time + secondsToFlicks(dt * this.rate);
    const end = this.loop?.end ?? this.seqDuration();
    const start = this.loop?.start ?? 0;
    if (this.rate > 0 && t >= end) { if (this.loop) t = start; else { t = end; this.time = t; this.emit("time", t); this.draw(); this.pause(); return; } }
    if (this.rate < 0 && t <= start) { t = start; this.time = t; this.emit("time", t); this.draw(); this.pause(); return; }
    this.time = t;
    this.emit("time", t);
    this.syncVideos(true);
    this.draw();
    this.frames++;
    this.raf = requestAnimationFrame(this.tick);
  };

  private activeVisual(t: Flicks): Clip[] {
    const seq = this.seq(); if (!seq) return [];
    const out: Clip[] = [];
    for (const tr of seq.videoTracks) {
      if (tr.muted) continue;
      const c = tr.clips.find((c) => c.enabled && t >= c.start && t < c.start + c.duration);
      if (c) out.push(c);
    }
    return out;
  }

  private syncVideos(playing: boolean) {
    for (const c of this.activeVisual(this.time)) {
      if (c.type !== "media") continue;
      const v = this.videos.get(c.mediaId); if (!v) continue;
      const src = flicksToSeconds(c.sourceIn + (this.time - c.start) * c.speed);
      if (playing && this.rate === 1 && c.speed === 1) {
        if (Math.abs(v.currentTime - src) > 0.25) v.currentTime = src;
        if (v.paused) void v.play().catch(() => undefined);
      } else { v.pause(); if (Math.abs(v.currentTime - src) > 0.01) v.currentTime = src; }
    }
  }

  private draw() {
    if (!this.ctx || !this.canvas) return;
    if (this.state !== "playing") this.syncVideos(false);
    this.paint(this.ctx, this.canvas.width, this.canvas.height, this.time);
  }

  private paint(g: CanvasRenderingContext2D, W: number, H: number, t: Flicks) {
    g.fillStyle = "#000"; g.fillRect(0, 0, W, H);
    const seq = this.seq(); if (!seq) return;
    const sw = seq.settings.width, sh = seq.settings.height;
    const s = Math.min(W / sw, H / sh);
    const ox = (W - sw * s) / 2, oy = (H - sh * s) / 2;
    g.save(); g.beginPath(); g.rect(ox, oy, sw * s, sh * s); g.clip();
    g.fillStyle = "#000"; g.fillRect(ox, oy, sw * s, sh * s);
    for (const c of this.activeVisual(t)) {
      const local = t - c.start;
      const tf = "transform" in c ? c.transform : undefined;
      const opacity = tf ? evaluate(tf.opacity, local) : 1;
      const scale: [number, number] = tf ? evaluate(tf.scale, local) : [1, 1];
      const pos: [number, number] = tf ? evaluate(tf.position, local) : [0, 0];
      const rot = tf ? evaluate(tf.rotation, local) : 0;
      g.save();
      g.globalAlpha = Math.max(0, Math.min(1, opacity));
      g.translate(ox + (sw / 2 + pos[0]) * s, oy + (sh / 2 + pos[1]) * s);
      g.rotate((rot * Math.PI) / 180);
      g.scale(scale[0], scale[1]);
      if (c.type === "media") {
        const v = this.videos.get(c.mediaId); const img = this.images.get(c.mediaId);
        const src: CanvasImageSource | undefined = img ?? v;
        const iw = img?.naturalWidth ?? v?.videoWidth ?? 0, ih = img?.naturalHeight ?? v?.videoHeight ?? 0;
        if (src && iw && ih) { const fit = Math.min(sw / iw, sh / ih) * s; try { g.drawImage(src, -iw * fit / 2, -ih * fit / 2, iw * fit, ih * fit); } catch { /* not ready */ } }
      } else if (c.type === "solid") {
        const col = evaluate(c.fill, local); g.fillStyle = `rgba(${col[0] * 255},${col[1] * 255},${col[2] * 255},${col[3]})`; g.fillRect(-sw * s / 2, -sh * s / 2, sw * s, sh * s);
      } else if (c.type === "text") {
        const col = evaluate(c.fill, local); const size = evaluate(c.font.size, local) * s;
        g.fillStyle = `rgba(${col[0] * 255},${col[1] * 255},${col[2] * 255},${col[3]})`;
        g.font = `${c.font.italic ? "italic " : ""}${c.font.weight} ${size}px "${c.font.family}", sans-serif`;
        g.textAlign = c.align; g.textBaseline = "middle";
        c.text.split("\n").forEach((line, i, arr) => g.fillText(line, 0, (i - (arr.length - 1) / 2) * size * 1.2));
      } else if (c.type === "scene3d") {
        const grd = g.createLinearGradient(0, -sh * s / 2, 0, sh * s / 2); grd.addColorStop(0, "#3a3a3a"); grd.addColorStop(1, "#1a1a1a");
        g.fillStyle = grd; g.fillRect(-sw * s / 2, -sh * s / 2, sw * s, sh * s);
        g.fillStyle = "#d0d0d0"; g.font = `${28 * s * 2}px sans-serif`; g.textAlign = "center"; g.fillText(`3D: ${c.name}`, 0, 0);
      }
      g.restore();
    }
    g.restore();
    void FLICKS_PER_SECOND;
  }
}

const createEngine: CreateEngine = () => new StubEngine();
export default createEngine;
