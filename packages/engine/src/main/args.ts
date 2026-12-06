/**
 * FFmpeg argument builders for the main-process media tools. Pure functions so
 * they can be unit-tested without spawning anything.
 */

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
  /** Encoders that passed the startup test encode. */
  available: Set<string>;
  hwaccel?: string;
}

export interface ProxyPlan {
  args: string[];
  encoder: string;
  container: "mp4" | "webm";
}

/**
 * Proxies (scale < 1) are short-GOP, B-frame-free edit files; intermediates
 * (scale 1) are high-quality full-res transcodes of codecs Chromium can't decode.
 */
export function proxyPlan(i: ProxyArgsInput): ProxyPlan {
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  const w = even(i.width * i.scale);
  const h = even(i.height * i.scale);
  const intermediate = i.scale === 1;
  const highDepth = i.bitDepth > 8 || i.hdr;
  const gop = intermediate ? 30 : 15;
  const scaleFilter = i.scale === 1 ? [] : [`scale=${w}:${h}:flags=bicubic`];
  const base = [
    "-hide_banner", "-loglevel", "error", "-nostdin", "-nostats",
    ...(i.hwaccel ? ["-hwaccel", i.hwaccel] : []),
    "-i", i.path,
    "-map", "0:v:0", "-an", "-sn", "-dn",
  ];
  const tail = ["-progress", "pipe:1", "-y", i.outPath];

  if (i.hasAlpha) {
    // Chromium decodes VP9 alpha in WebM; nothing else with alpha is portable.
    const vf = [...scaleFilter, "format=yuva420p"].join(",");
    return {
      encoder: "libvpx-vp9",
      container: "webm",
      args: [...base, "-vf", vf, "-c:v", "libvpx-vp9", "-crf", intermediate ? "20" : "32", "-b:v", "0",
        "-deadline", "good", "-cpu-used", intermediate ? "2" : "5", "-row-mt", "1", "-g", String(gop),
        "-auto-alt-ref", "0", "-metadata:s:v:0", "alpha_mode=1", ...tail],
    };
  }

  const cq = intermediate ? "18" : "23";
  if (highDepth) {
    const vf = [...scaleFilter, "format=p010le"].join(",");
    if (i.available.has("hevc_nvenc")) {
      return {
        encoder: "hevc_nvenc", container: "mp4",
        args: [...base, "-vf", vf, "-c:v", "hevc_nvenc", "-preset", intermediate ? "p5" : "p3", "-tune", "hq",
          "-rc", "vbr", "-cq", cq, "-b:v", "0", "-profile:v", "main10", "-g", String(gop), "-bf", "0",
          "-tag:v", "hvc1", "-movflags", "+faststart", ...tail],
      };
    }
    const vfSw = [...scaleFilter, "format=yuv420p10le"].join(",");
    return {
      encoder: "libx265", container: "mp4",
      args: [...base, "-vf", vfSw, "-c:v", "libx265", "-preset", intermediate ? "medium" : "ultrafast",
        "-crf", intermediate ? "16" : "24", "-profile:v", "main10",
        "-x265-params", `keyint=${gop}:min-keyint=${gop}:bframes=0:log-level=error`,
        "-tag:v", "hvc1", "-movflags", "+faststart", ...tail],
    };
  }
  const vf = [...scaleFilter, "format=yuv420p"].join(",");
  if (i.available.has("h264_nvenc") && w <= 4096 && h <= 4096) {
    return {
      encoder: "h264_nvenc", container: "mp4",
      args: [...base, "-vf", vf, "-c:v", "h264_nvenc", "-preset", intermediate ? "p5" : "p3", "-tune", "hq",
        "-rc", "vbr", "-cq", cq, "-b:v", "0", "-profile:v", "high", "-g", String(gop), "-bf", "0",
        "-movflags", "+faststart", ...tail],
    };
  }
  if (i.available.has("hevc_nvenc")) {
    return {
      encoder: "hevc_nvenc", container: "mp4",
      args: [...base, "-vf", vf, "-c:v", "hevc_nvenc", "-preset", intermediate ? "p5" : "p3", "-tune", "hq",
        "-rc", "vbr", "-cq", cq, "-b:v", "0", "-profile:v", "main", "-g", String(gop), "-bf", "0",
        "-tag:v", "hvc1", "-movflags", "+faststart", ...tail],
    };
  }
  return {
    encoder: "libx264", container: "mp4",
    args: [...base, "-vf", vf, "-c:v", "libx264", "-preset", intermediate ? "medium" : "veryfast",
      "-crf", intermediate ? "16" : "22", "-profile:v", "high", "-g", String(gop), "-keyint_min", String(gop),
      "-bf", "0", "-movflags", "+faststart", ...tail],
  };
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
