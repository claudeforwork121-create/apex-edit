/**
 * The Engine API. The UI half codes ONLY against this interface; the engine half
 * implements it in packages/engine. packages/engine-stub implements it with fake
 * output so the UI can run before the real engine exists.
 *
 * Process model (Electron):
 *  - The engine's renderer part runs in the UI's renderer process (it needs
 *    WebGL2/WebGPU, WebCodecs and WebAudio there).
 *  - The engine's main-process part (FFmpeg/ffprobe, file streaming, proxy
 *    generation, export muxing) is registered by apps/desktop's main.ts via
 *    `registerEngineMain()` exported from packages/engine/main.
 */
import type { Flicks, Rational } from "./time";
import type { SoftPaintChannel,
  Id, MediaAsset, Project, ParamValue, Model3DFormat, Color,
} from "./project";

/** See `Engine.modelMotion`. */
export interface ModelMotion {
  /** Bones, parents first, with rest = bind pose (local position and rotation). */
  bones: import("./retarget").RigBone[];
  /** Role → bone name from the file's own humanoid table (VRM). */
  overrides?: Partial<Record<import("./retarget").RetargetRole, string>>;
  /** Torso radius around the hips–chest line at rest (skeleton units), measured from the mesh. */
  torsoRadius?: number;
  /** The sampled clip: each frame's local rotations and hips position. */
  frames?: import("./retarget").SourceFrame[];
  fps?: number;
}

/* ------------------------------------------------------------------ */
/* Events                                                             */
/* ------------------------------------------------------------------ */

export type PlaybackState = "stopped" | "playing" | "paused" | "buffering";

export interface PlaybackStats {
  /** Frames actually presented per second over the last ~1 s. */
  fps: number;
  droppedFrames: number;
  decodeMsAvg: number;
  renderMsAvg: number;
  previewScale: number; // 1, 0.5, 0.25 ...
  gpuMemoryMB?: number;
}

export interface EngineEvents {
  /** Playhead moved. Fires every presented frame during playback (UI throttles). */
  time: (t: Flicks) => void;
  state: (s: PlaybackState) => void;
  stats: (s: PlaybackStats) => void;
  /** Audio meter levels in dBFS, per channel, ~30 Hz. */
  meters: (levelsDb: number[], peaksDb: number[]) => void;
  /** Non-fatal problem the UI should show (missing codec, offline media...). */
  warning: (w: { code: string; message: string; mediaId?: Id }) => void;
  error: (e: { code: string; message: string; fatal: boolean }) => void;
  /** Background job progress (proxy generation, waveform analysis, imports). */
  job: (j: JobStatus) => void;
}

export interface JobStatus {
  id: Id;
  kind: "import" | "proxy" | "waveform" | "thumbnails" | "export" | "model-convert" | "physics";
  label: string;
  progress: number; // 0..1
  state: "queued" | "running" | "done" | "failed" | "cancelled";
  error?: string;
}

/* ------------------------------------------------------------------ */
/* Registries (engine owns them; UI builds inspectors from them)      */
/* ------------------------------------------------------------------ */

export type ParamType = "number" | "angle" | "percent" | "boolean" | "enum" | "color" | "vec2" | "vec3" | "string" | "curve";

export interface ParamDescriptor {
  key: string;
  label: string;
  type: ParamType;
  default: ParamValue;
  min?: number;
  max?: number;
  /** Soft range for sliders (values outside are still allowed when typed). */
  softMin?: number;
  softMax?: number;
  step?: number;
  unit?: string; // "px", "°", "%", "dB", "K"...
  options?: { value: string; label: string }[]; // enum
  animatable: boolean;
  group?: string; // inspector section header
}

export interface EffectDescriptor {
  type: string; // "color.lift-gamma-gain"
  label: string;
  category: "Color" | "Blur & Sharpen" | "Distort" | "Stylize" | "Keying" | "Generate" | "Time" | "Transform" | "Audio" | "Utility";
  /** Which clip kinds it can be applied to. */
  appliesTo: ("video" | "audio")[];
  params: ParamDescriptor[];
  description?: string;
}

export interface TransitionDescriptor {
  type: string; // "dissolve.cross"
  label: string;
  category: "Dissolve" | "Wipe" | "Slide" | "Zoom" | "Light" | "3D" | "Audio";
  appliesTo: ("video" | "audio")[];
  defaultDuration: Flicks;
  params: ParamDescriptor[];
}

/* ------------------------------------------------------------------ */
/* Capabilities                                                       */
/* ------------------------------------------------------------------ */

export interface EngineCapabilities {
  gpuName: string;
  renderBackend: "webgpu" | "webgl2";
  hardwareDecode: { codec: string; maxWidth: number; maxHeight: number; maxFps: number; tenBit: boolean }[];
  encoders: EncoderInfo[];
  importExtensions: { video: string[]; audio: string[]; image: string[]; model3d: string[] };
  model3dFormats: Model3DFormat[];
  maxPreviewResolution: { width: number; height: number };
}

export interface EncoderInfo {
  id: string; // "h264_nvenc", "hevc_nvenc", "av1_nvenc", "prores_ks", "libx264"...
  label: string; // "H.264 (NVIDIA NVENC)"
  codec: "h264" | "hevc" | "av1" | "prores" | "dnxhr" | "vp9" | "png" | "gif";
  hardware: boolean;
  containers: ("mp4" | "mov" | "mkv" | "webm" | "mxf" | "gif" | "png-sequence")[];
  maxWidth: number;
  maxHeight: number;
  maxFps: number;
  tenBit: boolean;
  alpha: boolean;
}

/* ------------------------------------------------------------------ */
/* Export                                                             */
/* ------------------------------------------------------------------ */

export interface ExportJob {
  sequenceId: Id;
  outputPath: string;
  range: { start: Flicks; end: Flicks };
  video?: {
    encoderId: string;
    container: EncoderInfo["containers"][number];
    width: number;
    height: number;
    fps: Rational;
    rateControl: { mode: "cbr" | "vbr"; bitrateKbps: number; maxBitrateKbps?: number } | { mode: "cq"; quality: number };
    profile?: string; // "high", "main10"...
    tenBit: boolean;
    preset: "fastest" | "fast" | "balanced" | "quality" | "best";
    keyframeIntervalSec: number;
    colorSpace: "rec709" | "rec2020-pq" | "rec2020-hlg";
    alpha?: boolean;
  };
  audio?: {
    codec: "aac" | "opus" | "pcm_s16le" | "pcm_s24le" | "flac" | "mp3";
    bitrateKbps: number;
    sampleRate: number;
    channels: 1 | 2;
  };
  /** Render with full-res sources even if proxies exist (always true for final export). */
  useProxies: false;
  /** Motion-blur / temporal supersampling samples for 3D scenes (1 = off). */
  temporalSamples: number;
}

export interface ExportProgress {
  framesDone: number;
  framesTotal: number;
  fps: number;
  etaSec: number;
  phase: "preparing" | "rendering" | "muxing" | "done";
  /** Small preview of the latest frame (optional, ~2 Hz). */
  preview?: ImageBitmap;
}

export interface ExportHandle {
  done: Promise<{ outputPath: string; durationSec: number; sizeBytes: number }>;
  cancel(): void;
}

export interface ExportPreset {
  id: string;
  label: string; // "YouTube 4K 120fps (HEVC NVENC)"
  job: Omit<ExportJob, "sequenceId" | "outputPath" | "range">;
}

/* ------------------------------------------------------------------ */
/* 3D viewport (interactive scene editing)                            */
/* ------------------------------------------------------------------ */

export type GizmoMode = "translate" | "rotate" | "scale" | "none";
export type ViewportShading = "solid" | "material" | "rendered" | "wireframe";

export interface ObjectWorldPose {
  position: [number, number, number];
  /** Rotation quaternion [x, y, z, w]. */
  quaternion: [number, number, number, number];
  scale: [number, number, number];
  bounds?: { min: [number, number, number]; max: [number, number, number] };
}

export interface SceneViewport {
  /** Render the scene at this scene time. */
  setTime(t: Flicks): void;
  /** Look through the editor (free) camera, or through a scene camera. */
  setViewCamera(cameraId: Id | "editor"): void;
  setShading(mode: ViewportShading): void;
  setGrid(visible: boolean): void;
  /** Orbit/pan/zoom of the editor camera is handled by the engine (mouse on canvas). */
  frameObjects(ids: Id[]): void;
  setSelection(ids: Id[]): void;
  setGizmo(mode: GizmoMode, space: "local" | "world"): void;
  setSnap(snap: { translate?: number; rotateDeg?: number; scale?: number } | null): void;
  /** Object under a canvas pixel, or null. */
  pick(x: number, y: number): Id | null;
  /** Current editor camera as a transform, so the UI can "create camera from view". */
  getEditorCameraTransform(): { position: [number, number, number]; rotation: [number, number, number]; focalLengthMm: number };
  /**
   * World pose of an object (or of a named bone/part of a model) at the
   * viewport's current time, for placing cameras relative to it. `bounds` is
   * the posed world bounding box of a model. Null when not found / not loaded.
   */
  getWorldPose(objectId: Id, bone?: string): ObjectWorldPose | null;
  /**
   * Fired while the user drags a gizmo (live) and once at release (final=true).
   * The UI writes the final value into the project (+ keyframe if auto-key is on).
   */
  onTransform(cb: (e: { objectId: Id; bone?: string; position: [number, number, number]; rotation: [number, number, number]; scale: [number, number, number]; final: boolean;
    /** Pull/push posing (move gizmo on a bone): every bone the IK turned, as pose overrides (degrees, XYZ), plus a position override where the body was pulled along (the hips). */
    bones?: { bone: string; rotation: [number, number, number]; position?: [number, number, number] }[] }) => void): () => void;
  onSelect(cb: (ids: Id[], additive: boolean) => void): () => void;
  /**
   * Bone posing: show the model's joints and put the rotate gizmo on one bone
   * (null = back to object mode). Gizmo drags then arrive through onTransform
   * with `bone` set and `rotation` = the pose override (degrees, XYZ, applied
   * on top of the animation), position/scale unused.
   */
  setBoneSelection?(objectId: Id | null, bone: string | null): void;
  /** Highlight a bone in the view while it's hovered in a bone list (null clears). */
  highlightBone?(objectId: Id | null, bone: string | null): void;
  /** Editor-view look: background, grid, joint/gizmo size, hover color, FPS counter (all optional). */
  setViewOptions?(o: { background?: string; grid?: boolean; gridSize?: number; jointSize?: number; gizmoSize?: number; hoverColor?: string; fps?: boolean }): void;
  /** Frames per second of the editor view while the FPS option is on; null stops. */
  onFps?(cb: ((fps: number) => void) | null): void;
  /** Pull/push posing: keep the feet planted while dragging (default) or let the body follow freely. */
  /** `helpers`: also show bones that move no part of the mesh (IK targets, attachment points, the armature root). Default off. */
  setIkOptions?(o: { pinFeet?: boolean; limits?: boolean; pins?: Record<string, boolean>; helpers?: boolean }): void;
  /**
   * Property brush: paint soft-body values onto a model (null = stop). While on, the model shows
   * a heat map, left-drag on it paints (dragging off it still orbits), and each finished stroke
   * arrives through onPaint with the channel's full maps (store them in softBody.paint).
   */
  setPaintMode?(o: { objectId: Id; channel: SoftPaintChannel; value: number; radius: number; strength: number; mode: "paint" | "smooth" | "fill" | "erase" } | null): void;
  onPaint?(cb: (e: { objectId: Id; channel: SoftPaintChannel; maps: Record<string, string> }) => void): () => void;
  /**
   * Throw tool: drag from a model to set how it's thrown (the arrow's length is the speed; with
   * Shift the drag sets spin instead). null = off. Each release arrives through onThrow.
   */
  setThrowMode?(objectId: Id | null): void;
  /**
   * Direct controls (always on in the editor camera): click selects, then dragging the selected
   * joint pulls it (or turns only its parent, see setJointDrag) and dragging the selected model
   * slides it on the floor (Shift lifts); dragging empty space box-selects. Wheel or two-finger
   * swipe over the selection rotates it around the current axis (Shift = fine); elsewhere a
   * trackpad orbits (Shift pans) and a mouse wheel zooms; pinch / Ctrl/Cmd+wheel zooms; middle-drag
   * orbits (Shift pans). Right-click arrives through onContextMenu.
   */
  setRotateAxis?(axis: "view" | "x" | "y" | "z" | "twist"): void;
  setJointDrag?(mode: "limb" | "joint"): void;
  /** Rotate the selected joint or object (arrow keys): "current" = the axis set above; "tilt" = across the screen. */
  rotateSelection?(axis: "view" | "x" | "y" | "z" | "twist" | "tilt" | "current", deg: number, final?: boolean): void;
  onContextMenu?(cb: (e: { x: number; y: number; objectId: Id | null; bone: string | null }) => void): () => void;
  /** Joints of a model that move no part of its mesh. */
  helperBones?(objectId: Id): string[];
  /** Ghost poses while posing: stick figures of the model at its previous (orange) and next (green) keyframe. Default on. */
  setGhosts?(on: boolean): void;
  onThrow?(cb: (e: { objectId: Id; velocity?: [number, number, number]; spin?: [number, number, number] }) => void): () => void;
  /** A joint was clicked in bone mode. */
  onBoneSelect?(cb: (objectId: Id, bone: string) => void): () => void;
  /**
   * Ground snapping: cast a ray straight down from a world point and return the first visible
   * model surface it hits (scene units), skipping helpers and the `ignore` objects. Null when
   * nothing is below. `objectId` is the object that was hit.
   */
  surfaceBelow?(point: [number, number, number], opts?: { ignore?: Id[] }): { y: number; normal: [number, number, number]; objectId: Id } | null;
  resize(width: number, height: number, devicePixelRatio: number): void;
  dispose(): void;
}

/* ------------------------------------------------------------------ */
/* The Engine                                                         */
/* ------------------------------------------------------------------ */

export interface Engine {
  /** Attach to the program monitor canvas. Called once after mount. */
  init(opts: { programCanvas: HTMLCanvasElement; audioContext?: AudioContext }): Promise<void>;
  getCapabilities(): EngineCapabilities;

  /* ---- project ---- */
  /** Give the engine the latest immutable project snapshot (call after every edit). */
  setProject(project: Project): void;
  setActiveSequence(sequenceId: Id): void;

  /* ---- media ---- */
  /** Probe + register a file (video/audio/image/3D). Returns a ready MediaAsset (id assigned by engine). */
  importFile(path: string): Promise<MediaAsset>;
  /** Re-point an offline asset at a new path. */
  relink(mediaId: Id, newPath: string): Promise<MediaAsset>;
  /** Filmstrip thumbnails for timeline clips / bin. Engine caches. */
  getThumbnail(mediaId: Id, sourceTime: Flicks, height: number): Promise<ImageBitmap>;
  /**
   * Poster image of a 3D model asset. `framing: "map"` looks down at a three-quarter angle onto the
   * middle of a large environment, with a low sun and shadows, instead of fitting the whole bounds.
   */
  renderModelPoster?(mediaId: Id, width: number, height: number, opts?: { framing?: "object" | "map" }): Promise<ImageBitmap>;
  /**
   * A rigged model's skeleton for copying motion: rest = the pose its mesh was bound in, the file's
   * own humanoid bone names (VRM) and the torso's radius at rest; with `clipName`, that embedded
   * clip sampled at `fps` (default 30). Null when the model has no skeleton or failed to load.
   */
  modelMotion?(mediaId: Id, opts?: { clipName?: string; fps?: number }): Promise<ModelMotion | null>;
  /** Audio peaks for waveforms: min/max pairs per bucket, normalised -1..1. */
  getWaveform(mediaId: Id, bucketsPerSecond: number): Promise<Float32Array>;
  /**
   * Decoded audio of one media asset (not the sequence mix), mono, between two
   * source times. For analysis such as lip-sync visemes. Default 16 kHz.
   */
  getAudioSamples?(mediaId: Id, start: Flicks, end: Flicks, opts?: { sampleRate?: number }): Promise<Float32Array>;
  /** CAD Part Studio kernel (OpenCascade in a worker). */
  cad?: import("./cad").CadService;
  /** Motion capture from video (tracker download, body tracking). */
  mocap?: import("./mocap").MocapService;
  generateProxy(mediaId: Id, scale: 0.5 | 0.25): Promise<void>;
  setUseProxies(on: boolean): void;

  /* ---- transport ---- */
  play(): void;
  pause(): void;
  /** Accurate seek; resolves when the frame is on screen. */
  seek(t: Flicks): Promise<void>;
  /** J/K/L shuttle: 1, 2, 4, 8, -1, -2, ... and 0 for paused. */
  setRate(rate: number): void;
  setLoop(range: { start: Flicks; end: Flicks } | null): void;
  stepFrames(n: number): Promise<void>;
  getTime(): Flicks;
  getState(): PlaybackState;
  /** "auto" drops resolution to hold real-time frame rate. */
  setPreviewQuality(q: "full" | "half" | "quarter" | "auto"): void;
  /**
   * HDR preview: show HDR (PQ/HLG) sequences on the program monitor in extended range instead of
   * tone-mapping them to SDR. Needs WebGPU and a display/OS in HDR mode. Resolves to whether it's on.
   */
  setHdrPreview?(on: boolean): boolean;
  /** Program monitor canvas size changed. */
  resizeProgram(width: number, height: number, devicePixelRatio: number): void;
  setMasterVolume(gain: number): void;

  /** Render one frame of the active sequence (scopes, snapshots, "export frame"). */
  renderFrame(t: Flicks, opts?: { width?: number; height?: number }): Promise<ImageBitmap>;
  /**
   * Mix a range of the active sequence offline (e.g. for speech-to-text).
   * Returns mono samples at `sampleRate` (default 16 kHz).
   */
  renderAudio(start: Flicks, end: Flicks, opts?: { sampleRate?: number; onProgress?: (fraction: number) => void }): Promise<Float32Array>;
  /**
   * One exact decoded frame of a media asset (not the sequence): no effects or
   * transform, rotation metadata applied, scaled down to fit `maxHeight` (default:
   * full size). Used for motion tracking. Images return the image.
   */
  getSourceFrame(mediaId: Id, sourceTime: Flicks, opts?: { maxHeight?: number }): Promise<ImageBitmap>;
  /** Video scopes computed on the GPU from the current program frame. */
  getScopes(kinds: ("waveform" | "vectorscope" | "histogram" | "parade")[]): Promise<Record<string, ImageBitmap>>;

  /* ---- source monitor ---- */
  /** Preview a raw media asset (not the sequence) on a second canvas. */
  openSource(canvas: HTMLCanvasElement, mediaId: Id): Promise<SourcePlayer>;

  /* ---- 3D ---- */
  createSceneViewport(canvas: HTMLCanvasElement, sceneId: Id): Promise<SceneViewport>;
  /** Render a scene thumbnail/poster. */
  renderSceneThumbnail(sceneId: Id, t: Flicks, width: number, height: number): Promise<ImageBitmap>;

  /* ---- registries ---- */
  listEffects(): EffectDescriptor[];
  listTransitions(): TransitionDescriptor[];
  listExportPresets(): ExportPreset[];
  listFonts(): Promise<string[]>;

  /* ---- export ---- */
  startExport(job: ExportJob, onProgress: (p: ExportProgress) => void): ExportHandle;

  /* ---- events ---- */
  on<K extends keyof EngineEvents>(event: K, cb: EngineEvents[K]): () => void;

  dispose(): void;
}

export interface SourcePlayer {
  play(): void;
  pause(): void;
  seek(t: Flicks): Promise<void>;
  setRate(rate: number): void;
  getTime(): Flicks;
  onTime(cb: (t: Flicks) => void): () => void;
  resize(width: number, height: number, dpr: number): void;
  dispose(): void;
}

/** Factory every engine package exports as its default. */
export type CreateEngine = () => Engine;

/** Helper used by both halves. */
export const DEFAULT_BACKGROUND: Color = [0, 0, 0, 1];
