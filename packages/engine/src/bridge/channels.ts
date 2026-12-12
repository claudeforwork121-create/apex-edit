/**
 * IPC contract between the engine's renderer part and its main-process part.
 * The preload script exposes these on `window.apexEngine` (see src/preload).
 *
 * Everything that crosses this boundary is plain structured-clone data.
 * Main validates every argument (it is a trust boundary).
 */
import type { EncoderInfo, ExportJob, JobStatus, VideoStreamInfo, AudioStreamInfo } from "@apex/contract";

export const BRIDGE_GLOBAL = "apexEngine" as const;
export const ENGINE_VERSION = "0.1.0";

/* ------------------------------------------------------------------ */
/* Payload types                                                      */
/* ------------------------------------------------------------------ */

export interface FileStat {
  exists: boolean;
  isFile: boolean;
  sizeBytes: number;
  mtimeMs: number;
}

export interface BinaryStatus {
  available: boolean;
  path: string;
  source: "resources" | "env" | "path" | "missing";
  version?: string;
}

export interface HelloInfo {
  engineVersion: string;
  platform: string;
  ffmpeg: BinaryStatus;
  ffprobe: BinaryStatus;
  cacheDir: string;
  isDev: boolean;
  /** Hardware acceleration flags that worked in a probe decode (cuda, d3d11va...). */
  hwaccels: string[];
}

/** Result of ffprobe, already normalised into contract-friendly units. */
export interface ProbeResult {
  formatName: string;
  durationSec: number;
  /** Container start_time (ffmpeg rebases timestamps to this). */
  startTimeSec: number;
  bitRate?: number;
  /** "video" | "audio" | "image" decided from streams + container. */
  kind: "video" | "audio" | "image";
  video?: VideoStreamInfo & {
    profile?: string;
    level?: number;
    colorPrimaries?: string;
    colorRange?: string;
    fieldOrder?: string;
    startTimeSec: number;
    codecTag?: string;
  };
  audio?: AudioStreamInfo & { startTimeSec: number; bitRate?: number };
  /** Number of audio streams (for multi-track camera files). */
  audioStreamCount: number;
  tags: Record<string, string>;
}

export interface ThumbnailRequest {
  path: string;
  timeSec: number;
  height: number;
  /** Tone-map HDR (PQ/HLG) sources to SDR. */
  hdr?: boolean;
}

export interface ThumbnailStrip {
  times: number[];
  /** JPEG files, same order as times. */
  frames: Uint8Array[];
}

export interface ConformRequest {
  /** Stable identity of the source file (see mediaKey()). */
  key: string;
  path: string;
  sampleRate: number;
  /** Audio stream index among audio streams (0 = first). */
  streamIndex: number;
  /** Seconds from the container start_time to the media origin (first video frame), >= 0. */
  trimStartSec: number;
  /** Expected duration (for progress), seconds. */
  durationSec: number;
  label: string;
}

export interface ConformResult {
  /** Interleaved stereo float32 little-endian PCM at sampleRate. */
  pcmPath: string;
  /** Int16 min/max pairs (mono mix), peaksPerSecond buckets per second. */
  peaksPath: string;
  sampleRate: number;
  channels: 2;
  frames: number;
  peaksPerSecond: number;
}

export interface ProxyRequest {
  key: string;
  path: string;
  /** 1 = full-resolution "optimized media" (intermediate). */
  scale: 1 | 0.5 | 0.25;
  /** Source info so main can pick pixel format / HDR handling without re-probing. */
  bitDepth: number;
  hasAlpha: boolean;
  hdr: boolean;
  width: number;
  height: number;
  /** Codec this machine's Chromium can decode (renderer checks with VideoDecoder.isConfigSupported). */
  codec: "h264" | "hevc" | "av1" | "vp9";
  label: string;
}

export interface ProxyResult {
  path: string;
  encoder: string;
}

export interface ImageConvertRequest {
  key: string;
  path: string;
}

export interface StabilizeRequest {
  key: string;
  path: string;
  shakiness: number;
  accuracy: number;
  label: string;
}

/** Per-frame camera motion relative to the previous frame (px, radians, zoom %). */
export interface StabilizeResult {
  frames: { dx: number; dy: number; angle: number; zoom: number }[];
}

export type RawPixelFormat = "nv12" | "p010le" | "yuv422p10le" | "yuva444p10le" | "rgba" | "rgba64le";

export interface ExportSessionSpec {
  job: ExportJob;
  /**
   * How video frames arrive:
   *  - "mkv": the renderer encoded with WebCodecs and streams a Matroska
   *    elementary stream (ffmpeg stream-copies it).
   *  - "raw": the renderer streams raw frames; ffmpeg encodes them.
   *  - "png-sequence": raw frames written as numbered PNGs by ffmpeg.
   */
  video?: { kind: "mkv" } | { kind: "raw"; pixFmt: RawPixelFormat; width: number; height: number };
  /** Float32 interleaved PCM written beforehand with writeTemp(). */
  audioPcmPath?: string;
  audioSampleRate?: number;
  audioChannels?: 1 | 2;
  totalFrames: number;
}

export interface ExportFinishResult {
  outputPath: string;
  sizeBytes: number;
  durationSec: number;
}

/* ------------------------------------------------------------------ */
/* Channels                                                           */
/* ------------------------------------------------------------------ */

/** renderer → main request/response channels (ipcRenderer.invoke). */
export interface InvokeMap {
  "apex-engine:hello": { args: []; result: HelloInfo };
  "apex-engine:subscribe": { args: []; result: true };
  "apex-engine:stat": { args: [path: string]; result: FileStat };
  /** Image files near a 3D model (its folder, sibling/child texture folders). */
  "apex-engine:find-textures": { args: [modelPath: string]; result: string[] };
  "apex-engine:probe": { args: [path: string]; result: ProbeResult };
  "apex-engine:thumbnail": { args: [req: ThumbnailRequest]; result: Uint8Array };
  "apex-engine:thumbnail-strip": { args: [key: string, path: string, height: number, hdr: boolean, maxFrames: number]; result: ThumbnailStrip };
  "apex-engine:conform-audio": { args: [req: ConformRequest]; result: ConformResult };
  "apex-engine:proxy": { args: [req: ProxyRequest]; result: ProxyResult };
  "apex-engine:find-proxy": { args: [key: string, scale: 1 | 0.5 | 0.25]; result: string | null };
  "apex-engine:convert-image": { args: [req: ImageConvertRequest]; result: string };
  "apex-engine:stabilize": { args: [req: StabilizeRequest]; result: StabilizeResult };
  "apex-engine:encoders": { args: [refresh: boolean]; result: EncoderInfo[] };
  "apex-engine:fonts": { args: []; result: string[] };
  "apex-engine:read-file": { args: [path: string]; result: Uint8Array };
  "apex-engine:write-temp": { args: [name: string, data: Uint8Array]; result: string };
  "apex-engine:append-temp": { args: [path: string, data: Uint8Array]; result: number };
  "apex-engine:delete-temp": { args: [path: string]; result: void };
  "apex-engine:cancel-job": { args: [jobId: string]; result: void };
  "apex-engine:export-start": { args: [spec: ExportSessionSpec]; result: string };
  "apex-engine:export-finish": { args: [sessionId: string]; result: ExportFinishResult };
  "apex-engine:export-cancel": { args: [sessionId: string]; result: void };
  /** Back-pressure: resolves once main has written everything queued so far. */
  "apex-engine:export-drain": { args: [sessionId: string]; result: number };
  /** Motion capture engine (tracker runtime and model): whether it's downloaded. */
  "apex-engine:mocap-status": { args: []; result: MocapEngineStatus };
  /** Download it (progress arrives as "mocap-download" events). */
  "apex-engine:mocap-install": { args: []; result: MocapEngineStatus };
  "apex-engine:mocap-remove": { args: []; result: MocapEngineStatus };
}

/** renderer → main fire-and-forget channels (ipcRenderer.send). */
export interface SendMap {
  "apex-engine:export-data": { args: [sessionId: string, data: Uint8Array] };
}

export type InvokeChannel = keyof InvokeMap;
export type SendChannel = keyof SendMap;

export const INVOKE_CHANNELS: readonly InvokeChannel[] = [
  "apex-engine:hello",
  "apex-engine:subscribe",
  "apex-engine:stat",
  "apex-engine:find-textures",
  "apex-engine:probe",
  "apex-engine:thumbnail",
  "apex-engine:thumbnail-strip",
  "apex-engine:conform-audio",
  "apex-engine:proxy",
  "apex-engine:find-proxy",
  "apex-engine:convert-image",
  "apex-engine:stabilize",
  "apex-engine:encoders",
  "apex-engine:fonts",
  "apex-engine:read-file",
  "apex-engine:write-temp",
  "apex-engine:append-temp",
  "apex-engine:delete-temp",
  "apex-engine:cancel-job",
  "apex-engine:export-start",
  "apex-engine:export-finish",
  "apex-engine:export-cancel",
  "apex-engine:export-drain",
  "apex-engine:mocap-status",
  "apex-engine:mocap-install",
  "apex-engine:mocap-remove",
];

export const SEND_CHANNELS: readonly SendChannel[] = ["apex-engine:export-data"];

/** main → renderer push channel. */
export const EVENT_CHANNEL = "apex-engine:event" as const;

export type MainEvent =
  | { type: "job"; job: JobStatus }
  | { type: "log"; level: "info" | "warn" | "error"; message: string }
  | { type: "export-progress"; sessionId: string; encodedFrames: number; outTimeSec: number; speed: number }
  | { type: "mocap-download"; received: number; total: number };

/** Version of the pose tracker runtime the engine pins (MediaPipe Tasks Vision). */
export const MOCAP_RUNTIME_VERSION = "1.3.0";
export interface MocapEngineStatus {
  installed: boolean;
  downloading: boolean;
  version: string;
  /** Folder holding the runtime and model (in the app's data folder). */
  dir: string;
  /** Total download size in bytes. */
  downloadBytes: number;
  model: "heavy";
  files?: string[];
  /** Apex Edit's depth model, shipped inside the app (resources/engine/mocap/depth.bin). */
  depthPath?: string;
}

/** What the preload puts on window.apexEngine. */
export interface EngineBridge {
  invoke<C extends InvokeChannel>(channel: C, ...args: InvokeMap[C]["args"]): Promise<InvokeMap[C]["result"]>;
  send<C extends SendChannel>(channel: C, ...args: SendMap[C]["args"]): void;
  onEvent(cb: (e: MainEvent) => void): () => void;
}
