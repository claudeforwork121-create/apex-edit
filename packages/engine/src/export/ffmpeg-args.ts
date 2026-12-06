/**
 * FFmpeg command-line construction for exports (and, via encoderArgs, proxies).
 * Pure and exhaustively unit-tested (every preset, every platform encoder).
 */
import type { ExportJob } from "@apex/contract";
import type { ExportSessionSpec, RawPixelFormat } from "../bridge/channels";
import { VAAPI_DEVICE } from "./encoder-catalog";

export type VideoJob = NonNullable<ExportJob["video"]>;
type AudioJob = NonNullable<ExportJob["audio"]>;
type Preset = VideoJob["preset"];

/** VideoJob plus knobs proxies need (short GOP, no B-frames). */
export type EncodeSpec = VideoJob & { bframes?: number; gop?: number };

const NV_PRESET: Record<Preset, string> = { fastest: "p1", fast: "p3", balanced: "p4", quality: "p6", best: "p7" };
const X26X_PRESET: Record<Preset, string> = { fastest: "ultrafast", fast: "veryfast", balanced: "medium", quality: "slow", best: "slower" };
const SVT_PRESET: Record<Preset, string> = { fastest: "12", fast: "10", balanced: "8", quality: "6", best: "4" };
const VPX_CPU: Record<Preset, string> = { fastest: "8", fast: "5", balanced: "3", quality: "2", best: "1" };
const QSV_PRESET: Record<Preset, string> = { fastest: "veryfast", fast: "faster", balanced: "medium", quality: "slow", best: "veryslow" };
const AMF_QUALITY: Record<Preset, string> = { fastest: "speed", fast: "speed", balanced: "balanced", quality: "quality", best: "quality" };

const PRORES_PROFILES: Record<string, { id: string; vt: string; pixFmt: string }> = {
  proxy: { id: "0", vt: "proxy", pixFmt: "yuv422p10le" },
  lt: { id: "1", vt: "lt", pixFmt: "yuv422p10le" },
  standard: { id: "2", vt: "standard", pixFmt: "yuv422p10le" },
  hq: { id: "3", vt: "hq", pixFmt: "yuv422p10le" },
  "4444": { id: "4", vt: "4444", pixFmt: "yuv444p10le" },
  "4444xq": { id: "5", vt: "xq", pixFmt: "yuv444p10le" },
};

const DNX_PROFILES: Record<string, string> = {
  dnxhr_lb: "yuv422p", dnxhr_sq: "yuv422p", dnxhr_hq: "yuv422p", dnxhr_hqx: "yuv422p10le", dnxhr_444: "yuv444p10le",
};

export const MUXER: Record<VideoJob["container"], string> = {
  mp4: "mp4", mov: "mov", mkv: "matroska", webm: "webm", mxf: "mxf", gif: "gif", "png-sequence": "image2",
};

export const AUDIO_MUXER: Record<string, string> = {
  aac: "adts", opus: "ogg", mp3: "mp3", flac: "flac", pcm_s16le: "wav", pcm_s24le: "wav",
};

export const encoderFamily = (id: string): "nvenc" | "videotoolbox" | "qsv" | "amf" | "vaapi" | "cpu" => {
  if (id.endsWith("_nvenc")) return "nvenc";
  if (id.endsWith("_videotoolbox")) return "videotoolbox";
  if (id.endsWith("_qsv")) return "qsv";
  if (id.endsWith("_amf")) return "amf";
  if (id.endsWith("_vaapi")) return "vaapi";
  return "cpu";
};

export function gopFrames(v: Pick<VideoJob, "fps" | "keyframeIntervalSec">): number {
  return Math.max(1, Math.round((v.fps.num / v.fps.den) * Math.max(0.04, v.keyframeIntervalSec)));
}

export function colorTags(cs: VideoJob["colorSpace"]): { primaries: string; trc: string; matrix: string } {
  switch (cs) {
    case "rec2020-pq": return { primaries: "bt2020", trc: "smpte2084", matrix: "bt2020nc" };
    case "rec2020-hlg": return { primaries: "bt2020", trc: "arib-std-b67", matrix: "bt2020nc" };
    default: return { primaries: "bt709", trc: "bt709", matrix: "bt709" };
  }
}

const isHdr = (v: VideoJob) => v.colorSpace !== "rec709";

function proresProfile(v: VideoJob): { id: string; vt: string; pixFmt: string; key: string } {
  const key = (v.profile ?? "hq").toLowerCase().replace(/[\s_-]/g, "");
  const p = PRORES_PROFILES[key] ?? PRORES_PROFILES.hq!;
  const alpha = !!v.alpha && (key === "4444" || key === "4444xq");
  return { ...p, pixFmt: alpha ? "yuva444p10le" : p.pixFmt, key };
}

function dnxProfile(v: VideoJob): { profile: string; pixFmt: string } {
  let profile = (v.profile ?? (v.tenBit ? "dnxhr_hqx" : "dnxhr_hq")).toLowerCase();
  if (!profile.startsWith("dnxhr_")) profile = `dnxhr_${profile}`;
  const pixFmt = DNX_PROFILES[profile] ?? "yuv422p";
  return { profile: DNX_PROFILES[profile] ? profile : "dnxhr_hq", pixFmt };
}

/** Output pixel format the encoder will get (VAAPI: the format before hwupload). */
export function encoderPixFmt(v: VideoJob): string {
  const ten = v.tenBit;
  if (v.encoderId === "prores_videotoolbox") return proresProfile(v).pixFmt === "yuv422p10le" ? "p210le" : "p410le";
  if (encoderFamily(v.encoderId) !== "cpu") return ten ? "p010le" : "nv12";
  switch (v.encoderId) {
    case "libx264": case "libx265": case "libsvtav1": return ten ? "yuv420p10le" : "yuv420p";
    case "libvpx-vp9": return v.alpha ? "yuva420p" : ten ? "yuv420p10le" : "yuv420p";
    case "prores_ks": return proresProfile(v).pixFmt;
    case "dnxhd": return dnxProfile(v).pixFmt;
    case "png": return v.alpha || ten ? (ten ? "rgba64be" : "rgba") : "rgb24";
    case "gif": return "pal8";
    default: return ten ? "yuv420p10le" : "yuv420p";
  }
}

/**
 * Raw format the renderer should stream. The GPU does colour conversion and
 * chroma subsampling, so YUV encoders get YUV (no swscale matrix guessing) and
 * RGB/alpha encoders get RGBA.
 */
export function rawInputFormatFor(v: VideoJob): RawPixelFormat {
  switch (encoderPixFmt(v)) {
    case "nv12": case "yuv420p": return "nv12";
    case "p010le": case "yuv420p10le": return "p010le";
    case "yuv422p10le": case "yuv422p": case "p210le": return "yuv422p10le";
    case "yuv444p10le": case "yuva444p10le": case "yuva420p": case "rgba64be": case "p410le": return "rgba64le";
    default: return "rgba";
  }
}

const rawIsRgb = (f: RawPixelFormat) => f === "rgba" || f === "rgba64le";
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(x)));

function rateControlArgs(v: VideoJob): string[] {
  const rc = v.rateControl;
  const max = rc.mode === "vbr" ? rc.maxBitrateKbps ?? Math.round(rc.bitrateKbps * 1.5) : rc.mode === "cbr" ? rc.bitrateKbps : 0;
  const bitrate = rc.mode === "cq" ? [] : ["-b:v", `${rc.bitrateKbps}k`, "-maxrate", `${max}k`, "-bufsize", `${max * 2}k`];
  switch (encoderFamily(v.encoderId)) {
    case "nvenc":
      return rc.mode === "cq" ? ["-rc", "vbr", "-cq", String(clamp(rc.quality, 0, 51)), "-b:v", "0"] : ["-rc", rc.mode, ...bitrate];
    case "videotoolbox":
      if (v.encoderId === "prores_videotoolbox") return [];
      // Constant quality is -q:v 1..100 (higher = better); map CRF-like 0..51 onto it.
      return rc.mode === "cq" ? ["-q:v", String(clamp(100 - (rc.quality / 51) * 100, 1, 100))]
        : ["-b:v", `${rc.bitrateKbps}k`, ...(rc.mode === "cbr" ? ["-constant_bit_rate", "1"] : [])];
    case "qsv":
      return rc.mode === "cq" ? ["-global_quality", String(clamp(rc.quality, 1, 51))] : bitrate;
    case "amf":
      return rc.mode === "cq"
        ? ["-rc", "cqp", "-qp_i", String(clamp(rc.quality, 0, 51)), "-qp_p", String(clamp(rc.quality + 2, 0, 51)), "-qp_b", String(clamp(rc.quality + 4, 0, 51))]
        : ["-rc", rc.mode === "cbr" ? "cbr" : "vbr_peak", ...bitrate];
    case "vaapi":
      return rc.mode === "cq" ? ["-rc_mode", "CQP", "-qp", String(clamp(rc.quality, 1, 51))] : ["-rc_mode", rc.mode === "cbr" ? "CBR" : "VBR", ...bitrate];
    default: break;
  }
  const enc = v.encoderId;
  if (enc === "libx264" || enc === "libx265") {
    if (rc.mode === "cq") return ["-crf", String(clamp(rc.quality, 0, 51))];
    if (rc.mode === "cbr") return ["-b:v", `${rc.bitrateKbps}k`, "-minrate", `${rc.bitrateKbps}k`, "-maxrate", `${rc.bitrateKbps}k`, "-bufsize", `${rc.bitrateKbps * 2}k`];
    return bitrate;
  }
  if (enc === "libsvtav1") return rc.mode === "cq" ? ["-crf", String(clamp(rc.quality, 0, 63))] : ["-b:v", `${rc.bitrateKbps}k`];
  if (enc === "libvpx-vp9") {
    if (rc.mode === "cq") return ["-crf", String(clamp(rc.quality, 0, 63)), "-b:v", "0"];
    if (rc.mode === "cbr") return ["-b:v", `${rc.bitrateKbps}k`, "-minrate", `${rc.bitrateKbps}k`, "-maxrate", `${rc.bitrateKbps}k`];
    return ["-b:v", `${rc.bitrateKbps}k`, ...(rc.maxBitrateKbps ? ["-maxrate", `${rc.maxBitrateKbps}k`] : [])];
  }
  return []; // intra codecs (ProRes, DNxHR, PNG, GIF) are profile-driven
}

/** `-c:v …` and everything specific to one encoder. */
export function encoderArgs(v: EncodeSpec): string[] {
  const g = String(v.gop ?? gopFrames(v));
  const tags = colorTags(v.colorSpace);
  const preset = v.preset;
  const hq = preset === "quality" || preset === "best";
  const bf = String(v.bframes ?? (preset === "fastest" ? 0 : 2));
  const id = v.encoderId;
  switch (id) {
    case "h264_nvenc": case "hevc_nvenc": case "av1_nvenc": {
      const profile = id === "h264_nvenc" ? v.profile ?? (v.tenBit ? "high10" : "high") : id === "hevc_nvenc" ? v.profile ?? (v.tenBit ? "main10" : "main") : undefined;
      return ["-c:v", id, "-preset", NV_PRESET[preset], "-tune", "hq", ...rateControlArgs(v), ...(profile ? ["-profile:v", profile] : []),
        "-g", g, ...(id !== "av1_nvenc" ? ["-bf", bf] : []), "-spatial-aq", "1", ...(hq ? ["-multipass", "qres"] : [])];
    }
    case "h264_videotoolbox": case "hevc_videotoolbox":
      return ["-c:v", id, ...rateControlArgs(v), "-profile:v", v.profile ?? (id === "h264_videotoolbox" ? "high" : v.tenBit ? "main10" : "main"),
        "-g", g, "-allow_sw", "1", "-realtime", hq ? "0" : "1", ...(v.bframes === 0 ? ["-bf", "0"] : [])];
    case "prores_videotoolbox":
      return ["-c:v", id, "-profile:v", proresProfile(v).vt];
    case "h264_qsv": case "hevc_qsv": case "av1_qsv":
      return ["-c:v", id, "-preset", QSV_PRESET[preset], ...rateControlArgs(v),
        ...(id === "hevc_qsv" ? ["-profile:v", v.profile ?? (v.tenBit ? "main10" : "main")] : id === "h264_qsv" ? ["-profile:v", v.profile ?? "high"] : []),
        "-g", g, ...(id !== "av1_qsv" ? ["-bf", bf] : [])];
    case "h264_amf": case "hevc_amf": case "av1_amf":
      return ["-c:v", id, "-quality", AMF_QUALITY[preset], ...rateControlArgs(v),
        ...(id === "hevc_amf" && v.tenBit ? ["-profile:v", "main10"] : []), "-g", g, ...(id === "h264_amf" ? ["-bf", bf] : [])];
    case "h264_vaapi": case "hevc_vaapi": case "av1_vaapi":
      return ["-c:v", id, ...rateControlArgs(v),
        ...(id === "hevc_vaapi" ? ["-profile:v", v.tenBit ? "main10" : "main"] : id === "h264_vaapi" ? ["-profile:v", "high"] : []),
        "-g", g, ...(id !== "av1_vaapi" ? ["-bf", bf] : [])];
    case "libx264":
      return ["-c:v", "libx264", "-preset", X26X_PRESET[preset], ...rateControlArgs(v),
        "-profile:v", v.profile ?? (v.tenBit ? "high10" : "high"), "-g", g, "-keyint_min", g, ...(v.bframes !== undefined ? ["-bf", bf] : [])];
    case "libx265": {
      const params = [`keyint=${g}`, `min-keyint=${g}`, "log-level=error"];
      if (v.bframes !== undefined) params.push(`bframes=${v.bframes}`);
      if (isHdr(v)) params.push("hdr-opt=1", "repeat-headers=1", `colorprim=${tags.primaries}`, `transfer=${tags.trc}`, `colormatrix=${tags.matrix}`);
      return ["-c:v", "libx265", "-preset", X26X_PRESET[preset], ...rateControlArgs(v),
        "-profile:v", v.profile ?? (v.tenBit ? "main10" : "main"), "-x265-params", params.join(":")];
    }
    case "libsvtav1":
      return ["-c:v", "libsvtav1", "-preset", SVT_PRESET[preset], ...rateControlArgs(v), "-g", g];
    case "libvpx-vp9":
      return ["-c:v", "libvpx-vp9", ...rateControlArgs(v), "-deadline", preset === "fastest" ? "realtime" : "good",
        "-cpu-used", VPX_CPU[preset], "-row-mt", "1", "-g", g,
        ...(v.tenBit && !v.alpha ? ["-profile:v", "2"] : []),
        ...(v.alpha ? ["-auto-alt-ref", "0", "-metadata:s:v:0", "alpha_mode=1"] : [])];
    case "prores_ks": {
      const p = proresProfile(v);
      return ["-c:v", "prores_ks", "-profile:v", p.id, "-vendor", "apl0", ...(p.pixFmt === "yuva444p10le" ? ["-alpha_bits", "16"] : [])];
    }
    case "dnxhd":
      return ["-c:v", "dnxhd", "-profile:v", dnxProfile(v).profile];
    case "png":
      return ["-c:v", "png", "-pred", "mixed"];
    case "gif":
      return ["-c:v", "gif", "-loop", "0"];
    default:
      throw new Error(`Unknown encoder: ${id}`);
  }
}

/** Global args that must precede the inputs (hardware device setup). */
export const preInputArgs = (encoderId: string): string[] =>
  encoderFamily(encoderId) === "vaapi" ? ["-vaapi_device", VAAPI_DEVICE] : [];

/** Filters appended after colour handling (VAAPI needs frames uploaded to the GPU). */
export const hwUploadFilters = (encoderId: string, pixFmt: string): string[] =>
  encoderFamily(encoderId) === "vaapi" ? [`format=${pixFmt}`, "hwupload"] : [];

/** Whether `-pix_fmt` should be passed (VAAPI frames are already hw surfaces). */
export const wantsPixFmtArg = (encoderId: string): boolean => encoderId !== "gif" && encoderFamily(encoderId) !== "vaapi";

function audioCodec(a: AudioJob, container: VideoJob["container"] | "audio-only"): { args: string[]; note?: string } {
  const br = `${Math.max(32, Math.round(a.bitrateKbps))}k`;
  const base = ["-ar", String(a.sampleRate), "-ac", String(a.channels)];
  const c = container;
  const pcmOk = c === "mov" || c === "mkv" || c === "mxf" || c === "audio-only";
  switch (a.codec) {
    case "aac":
      if (c === "webm") return { args: ["-c:a", "libopus", "-b:a", br, ...base], note: "AAC isn't allowed in WebM; used Opus" };
      return { args: ["-c:a", "aac", "-b:a", br, ...base] };
    case "opus":
      if (c === "mov") return { args: ["-c:a", "aac", "-b:a", br, ...base], note: "Opus isn't allowed in MOV; used AAC" };
      return { args: ["-c:a", "libopus", "-b:a", br, ...(a.sampleRate === 48000 ? base : ["-ar", "48000", "-ac", String(a.channels)])] };
    case "mp3":
      if (c === "webm") return { args: ["-c:a", "libopus", "-b:a", br, ...base], note: "MP3 isn't allowed in WebM; used Opus" };
      return { args: ["-c:a", "libmp3lame", "-b:a", br, ...base] };
    case "flac":
      if (c === "mov" || c === "webm") return { args: ["-c:a", c === "webm" ? "libopus" : "aac", "-b:a", "320k", ...base], note: `FLAC isn't allowed in ${c.toUpperCase()}` };
      return { args: ["-c:a", "flac", ...(c === "mp4" ? ["-strict", "-2"] : []), ...base] };
    case "pcm_s16le":
    case "pcm_s24le":
      if (!pcmOk) return { args: ["-c:a", "aac", "-b:a", "320k", ...base], note: `PCM isn't allowed in ${c.toUpperCase()}; used AAC 320k` };
      return { args: ["-c:a", a.codec, ...base] };
  }
}

export interface ExportArgs {
  args: string[];
  /** Real output target (pattern for image sequences). */
  outputPath: string;
  notes: string[];
}

/** PNG sequences need a %06d pattern. */
export function sequencePattern(outputPath: string): string {
  if (/%0?\d*d/.test(outputPath)) return outputPath;
  const dot = outputPath.lastIndexOf(".");
  const slash = Math.max(outputPath.lastIndexOf("/"), outputPath.lastIndexOf("\\"));
  if (dot > slash) return `${outputPath.slice(0, dot)}_%06d${outputPath.slice(dot)}`;
  return `${outputPath}_%06d.png`;
}

export function buildExportArgs(spec: ExportSessionSpec): ExportArgs {
  const { job } = spec;
  const v = job.video;
  const a = job.audio;
  const notes: string[] = [];
  if (!v && !a) throw new Error("Export needs video, audio, or both");
  const args = ["-hide_banner", "-loglevel", "error", "-nostdin", "-nostats", "-y"];
  let inputIndex = 0;
  let videoInput = -1;
  let audioInput = -1;
  const raw = v && spec.video?.kind === "raw" ? spec.video : null;

  if (v) {
    if (!spec.video) throw new Error("Video export needs a video input description");
    if (raw) args.push(...preInputArgs(v.encoderId));
    if (spec.video.kind === "mkv") {
      args.push("-thread_queue_size", "1024", "-f", "matroska", "-i", "pipe:0");
    } else {
      args.push("-thread_queue_size", "1024", "-f", "rawvideo", "-pix_fmt", spec.video.pixFmt,
        "-video_size", `${spec.video.width}x${spec.video.height}`, "-framerate", `${v.fps.num}/${v.fps.den}`, "-i", "pipe:0");
    }
    videoInput = inputIndex++;
  }
  const audioContainerOk = !v || (v.container !== "gif" && v.container !== "png-sequence");
  if (a && spec.audioPcmPath && audioContainerOk) {
    args.push("-f", "f32le", "-ar", String(spec.audioSampleRate ?? a.sampleRate), "-ac", String(spec.audioChannels ?? 2), "-i", spec.audioPcmPath);
    audioInput = inputIndex++;
  } else if (a && !audioContainerOk) {
    notes.push(`${v!.container} has no audio; audio skipped`);
  }

  if (videoInput >= 0 && v && spec.video) {
    args.push("-map", `${videoInput}:v:0`);
    if (!raw) {
      args.push("-c:v", "copy");
    } else {
      const tags = colorTags(v.colorSpace);
      const pixFmt = encoderPixFmt(v);
      const filters: string[] = [];
      if (v.encoderId === "gif") {
        filters.push("split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4");
      } else if (rawIsRgb(raw.pixFmt) && !pixFmt.startsWith("rgb")) {
        // RGB → YUV with the right matrix (swscale defaults to BT.601).
        filters.push(`scale=out_color_matrix=${tags.matrix === "bt2020nc" ? "bt2020" : "bt709"}:out_range=tv`);
      }
      filters.push(...hwUploadFilters(v.encoderId, pixFmt));
      if (filters.length) args.push("-vf", filters.join(","));
      args.push(...encoderArgs(v));
      if (wantsPixFmtArg(v.encoderId)) args.push("-pix_fmt", pixFmt);
    }
    if (v.encoderId !== "gif" && v.encoderId !== "png") {
      const tags = colorTags(v.colorSpace);
      args.push("-color_primaries", tags.primaries, "-color_trc", tags.trc, "-colorspace", tags.matrix, "-color_range", "tv");
    }
    const hevc = v.encoderId.startsWith("hevc_") || v.encoderId === "libx265";
    if (hevc && (v.container === "mp4" || v.container === "mov")) args.push("-tag:v", "hvc1");
  }
  if (audioInput >= 0 && a) {
    args.push("-map", `${audioInput}:a:0`);
    const ac = audioCodec(a, v ? v.container : "audio-only");
    args.push(...ac.args);
    if (ac.note) notes.push(ac.note);
  }

  let outputPath = job.outputPath;
  if (v) {
    if (v.container === "mp4" || v.container === "mov") args.push("-movflags", "+faststart+write_colr");
    if (v.container === "png-sequence") { outputPath = sequencePattern(job.outputPath); args.push("-start_number", "0"); }
    args.push("-f", MUXER[v.container]);
  } else if (a) {
    args.push("-f", AUDIO_MUXER[a.codec] ?? "wav");
  }
  args.push("-progress", "pipe:1", outputPath);
  return { args, outputPath, notes };
}
