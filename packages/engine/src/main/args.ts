/**
 * FFmpeg argument builders for the main-process media tools. Pure functions so
 * they can be unit-tested without spawning anything.
 */
import { CODEC_CHAIN, ENCODER_CATALOG } from "../export/encoder-catalog";
import { encoderArgs, encoderFamily, encoderPixFmt, hwUploadFilters, preInputArgs, type EncodeSpec } from "../export/ffmpeg-args";

/** SDR tone-map for PQ/HLG sources (needs zscale/libzimg, present in the GPL builds). */
export const HDR_TO_SDR =
  "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p";

const fmtTime = (s: number) => Math.max(0, s).toFixed(3);

export interface ThumbArgsInput {
  path: string;
  timeSec: number;
  height: number;
  hdr: boolean;
  hwaccel?: string;
  isImage?: boolean;
}

export function thumbnailArgs(i: ThumbArgsInput): string[] {
  const h = Math.max(8, Math.min(2160, Math.round(i.height / 2) * 2));
  const vf = [i.hdr ? HDR_TO_SDR : "", `scale=-2:${h}:flags=bilinear`].filter(Boolean).join(",");
  return [
    "-hide_banner", "-loglevel", "error", "-nostdin",
    ...(i.hwaccel && !i.isImage ? ["-hwaccel", i.hwaccel] : []),
    ...(i.isImage ? [] : ["-ss", fmtTime(i.timeSec)]),
    "-i", i.path,
    "-frames:v", "1", "-an", "-sn", "-dn",
    "-vf", vf,
    "-pix_fmt", "yuvj420p",
    "-f", "image2pipe", "-c:v", "mjpeg", "-q:v", "4",
    "pipe:1",
  ];
}

export interface StripArgsInput {
  path: string;
  height: number;
  hdr: boolean;
  durationSec: number;
  maxFrames: number;
}

/**
 * One pass over the keyframes (fast: non-key frames are never decoded), at most
 * one thumbnail per interval. `showinfo` prints the pts of every emitted frame.
 */
export function thumbnailStripArgs(i: StripArgsInput): string[] {
  const h = Math.max(8, Math.min(1080, Math.round(i.height / 2) * 2));
  const interval = Math.max(0.5, i.durationSec / Math.max(1, i.maxFrames));
  const select = `select='isnan(prev_selected_t)+gte(t-prev_selected_t\\,${interval.toFixed(3)})'`;
  const vf = [i.hdr ? HDR_TO_SDR : "", select, `scale=-2:${h}:flags=bilinear`, "showinfo"].filter(Boolean).join(",");
  return [
    "-hide_banner", "-loglevel", "info", "-nostdin", "-nostats",
    "-skip_frame", "nokey",
    "-i", i.path,
    "-an", "-sn", "-dn",
    "-vf", vf,
    "-fps_mode", "passthrough",
    "-pix_fmt", "yuvj420p",
    "-f", "image2pipe", "-c:v", "mjpeg", "-q:v", "5",
    "pipe:1",
  ];
}

/** Extract `pts_time:` values from showinfo stderr lines. */
export function parseShowinfoTime(line: string): number | null {
  if (!line.includes("showinfo")) return null;
  const m = /pts_time:\s*(-?[\d.]+)/.exec(line);
  return m ? Number(m[1]) : null;
}

/** Split a concatenated MJPEG stream into individual JPEG files. */
export class JpegSplitter {
  private buf: Buffer = Buffer.alloc(0);
  readonly frames: Buffer[] = [];

  push(chunk: Buffer): void {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    for (;;) {
      const start = this.buf.indexOf(SOI);
      if (start < 0) { this.buf = Buffer.alloc(0); return; }
      const end = this.buf.indexOf(EOI, start + 2);
      if (end < 0) { if (start > 0) this.buf = this.buf.subarray(start); return; }
      this.frames.push(Buffer.from(this.buf.subarray(start, end + 2)));
      this.buf = this.buf.subarray(end + 2);
    }
  }
}
const SOI = Buffer.from([0xff, 0xd8, 0xff]);
const EOI = Buffer.from([0xff, 0xd9]);

export interface ConformArgsInput {
  path: string;
  streamIndex: number;
  sampleRate: number;
  /** Seconds between the container's start_time and the media origin (≥ 0). */
  trimStartSec: number;
  outPath: string;
}

/**
 * Decode one audio stream to interleaved stereo float32 at sampleRate.
 * ffmpeg shifts timestamps so the container start is 0; `first_pts=0` pads any
 * gap before the first audio sample, then we trim to the media origin (the first
 * video frame), so PCM frame N is exactly media time N / sampleRate.
 */
export function conformArgs(i: ConformArgsInput): string[] {
  // async=1 fills gaps / drops overlaps so sample index == time.
  const filters = [`aresample=${i.sampleRate}:async=1:first_pts=0`];
  if (i.trimStartSec > 0.0005) filters.push(`atrim=start=${i.trimStartSec.toFixed(6)}`, "asetpts=PTS-STARTPTS");
  return [
    "-hide_banner", "-loglevel", "error", "-nostdin", "-nostats",
    "-i", i.path,
    "-map", `0:a:${Math.max(0, Math.floor(i.streamIndex))}`,
    "-vn", "-sn", "-dn",
    "-af", filters.join(","),
    "-ac", "2", "-ar", String(i.sampleRate),
    "-c:a", "pcm_f32le", "-f", "f32le",
    "-progress", "pipe:1",
    "-y", i.outPath,
  ];
}

export interface ProxyArgsInput {
  path: string;
  outPath: string;
  scale: 1 | 0.5 | 0.25;
  width: number;
  height: number;
  bitDepth: number;
  hasAlpha: boolean;
  hdr: boolean;
  /** Codec the renderer verified it can decode on this machine. */
  codec: "h264" | "hevc" | "av1" | "vp9";
  /** Encoders that passed the startup test encode. */
  available: ReadonlySet<string>;
  hwaccel?: string;
}

export interface ProxyPlan {
  args: string[];
  encoder: string;
  container: "mp4" | "webm";
}

/**
 * Proxies (scale < 1) are short-GOP, B-frame-free edit files; intermediates
 * (scale 1) are high-quality full-res transcodes of codecs this machine's
 * Chromium can't decode. The encoder is the best one available for the codec
 * (NVENC → VideoToolbox → Quick Sync → AMF → VAAPI → CPU).
 */
export function proxyPlan(i: ProxyArgsInput): ProxyPlan {
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  const w = even(i.width * i.scale);
  const h = even(i.height * i.scale);
  const intermediate = i.scale === 1;
  const codec = i.hasAlpha ? "vp9" : i.codec;
  const chain = CODEC_CHAIN[codec] ?? ["libx264"];
  // H.264 hardware encoders top out at 4096 wide.
  const fits = (id: string) => !(id.startsWith("h264_") && (w > 4096 || h > 4096));
  const encoder = chain.find((id) => (ENCODER_CATALOG[id]?.hardware ? i.available.has(id) : true) && fits(id)) ?? chain[chain.length - 1]!;
  const tenBit = (i.bitDepth > 8 || i.hdr) && codec !== "h264" && (ENCODER_CATALOG[encoder]?.tenBit ?? false);
  const gop = intermediate ? 30 : 15;
  const spec: EncodeSpec = {
    encoderId: encoder,
    container: codec === "vp9" ? "webm" : "mp4",
    width: w, height: h,
    fps: { num: 30, den: 1 },
    rateControl: { mode: "cq", quality: intermediate ? (codec === "vp9" ? 20 : 18) : codec === "vp9" ? 32 : 23 },
    tenBit,
    preset: intermediate ? "quality" : "fast",
    keyframeIntervalSec: 1,
    colorSpace: "rec709",
    alpha: i.hasAlpha,
    gop,
    bframes: 0,
  };
  const pixFmt = encoderPixFmt(spec);
  const filters = [...(i.scale === 1 ? [] : [`scale=${w}:${h}:flags=bicubic`])];
  if (encoderFamily(encoder) === "vaapi") filters.push(...hwUploadFilters(encoder, pixFmt));
  else filters.push(`format=${pixFmt}`);
  const container: ProxyPlan["container"] = codec === "vp9" ? "webm" : "mp4";
  const args = [
    "-hide_banner", "-loglevel", "error", "-nostdin", "-nostats",
    ...preInputArgs(encoder),
    ...(i.hwaccel ? ["-hwaccel", i.hwaccel] : []),
    "-i", i.path,
    "-map", "0:v:0", "-an", "-sn", "-dn",
    "-vf", filters.join(","),
    ...encoderArgs(spec),
    ...(codec === "hevc" ? ["-tag:v", "hvc1"] : []),
    ...(container === "mp4" ? ["-movflags", "+faststart"] : []),
    "-progress", "pipe:1", "-y", i.outPath,
  ];
  return { args, encoder, container };
}

/** Convert an image Chromium can't decode (TIFF, EXR, DPX, TGA, HDR) to 16-bit PNG. */
export function convertImageArgs(path: string, outPath: string): string[] {
  return [
    "-hide_banner", "-loglevel", "error", "-nostdin",
    "-i", path, "-frames:v", "1",
    "-pix_fmt", "rgba64be", "-c:v", "png", "-f", "image2", "-update", "1",
    "-y", outPath,
  ];
}

/**
 * vidstab pass 1: local motion analysis. Run with cwd = a scratch directory so
 * the result file name needs no filtergraph escaping (Windows drive colons).
 */
export function stabilizeDetectArgs(path: string, shakiness: number, accuracy: number): string[] {
  const s = Math.max(1, Math.min(10, Math.round(shakiness)));
  const a = Math.max(1, Math.min(15, Math.round(accuracy)));
  return [
    "-hide_banner", "-loglevel", "error", "-nostdin", "-nostats",
    "-i", path, "-an", "-sn", "-dn",
    "-vf", `vidstabdetect=shakiness=${s}:accuracy=${a}:result=motion.trf`,
    "-f", "null", "-progress", "pipe:1", "-",
  ];
}

/**
 * vidstab pass 2: with debug=1 vidstabtransform writes global_motions.trf
 * (per-frame camera motion: dx dy angle zoom) into the working directory.
 */
export function stabilizeMotionArgs(path: string): string[] {
  return [
    "-hide_banner", "-loglevel", "error", "-nostdin", "-nostats",
    "-i", path, "-an", "-sn", "-dn",
    "-vf", "vidstabtransform=input=motion.trf:smoothing=0:debug=1",
    "-f", "null", "-progress", "pipe:1", "-",
  ];
}

/** Parse vid.stab's global_motions.trf ("<n> dx dy alpha zoom extra" lines, '#' comments). */
export function parseGlobalMotions(text: string): { dx: number; dy: number; angle: number; zoom: number }[] {
  const out: { dx: number; dy: number; angle: number; zoom: number }[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const f = line.split(/\s+/).map(Number);
    if (f.length < 5 || f.slice(1, 5).some((x) => !Number.isFinite(x))) continue;
    out.push({ dx: f[1]!, dy: f[2]!, angle: f[3]!, zoom: f[4]! });
  }
  return out;
}
