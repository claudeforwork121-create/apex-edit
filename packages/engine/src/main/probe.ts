/** ffprobe → ProbeResult. The parser is pure so it can be unit-tested with captured JSON. */
import type { Rational } from "@apex/contract";
import type { ProbeResult } from "../bridge/channels";
import { BROWSER_IMAGE_EXTENSIONS, IMPORT_EXTENSIONS, extensionOf } from "../core/formats";
import { parseRational, snapToCommon, fromDecimal } from "../core/rational";
import { run, stderrTail } from "./ffmpeg";

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : typeof v === "number" ? String(v) : undefined);
const num = (v: unknown): number | undefined => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};

/** Bit depth from a pixel format name (yuv420p10le → 10). */
export function bitDepthFromPixFmt(pixFmt: string | undefined): number {
  if (!pixFmt) return 8;
  const f = pixFmt.toLowerCase();
  if (/f(16|32)(le|be)?$/.test(f)) return 16; // float formats: treat as high precision
  if (/^(rgba64|bgra64|rgb48|bgr48)/.test(f)) return 16;
  if (/^(x2rgb10|x2bgr10|v210|y210)/.test(f)) return 10;
  const planar = /p(\d{2,3})(le|be)?$/.exec(f); // yuv420p10le, gbrp12le, p010le
  if (planar) {
    const d = Number(planar[1]);
    if (d >= 9 && d <= 16) return d;
  }
  const gray = /^(gray|ya)(\d{1,2})(le|be)?$/.exec(f); // gray10le, ya16le
  if (gray) {
    const d = Number(gray[2]);
    if (d >= 9 && d <= 16) return d;
  }
  return 8;
}

export const pixFmtHasAlpha = (pixFmt: string | undefined): boolean =>
  !!pixFmt && /^(yuva|gbrap|rgba|bgra|argb|abgr|ya\d|ya8|pal8)/.test(pixFmt);

/** Clockwise display rotation in degrees [0, 360). */
export function rotationFromStream(stream: Json): number {
  let deg: number | undefined;
  const sideData = stream.side_data_list;
  if (Array.isArray(sideData)) {
    for (const sd of sideData) {
      if (isObj(sd) && num(sd.rotation) !== undefined) {
        // ffprobe reports the display-matrix angle counter-clockwise.
        deg = -num(sd.rotation)!;
        break;
      }
    }
  }
  if (deg === undefined && isObj(stream.tags)) {
    const r = num(stream.tags.rotate);
    if (r !== undefined) deg = r;
  }
  if (deg === undefined) return 0;
  const n = ((Math.round(deg) % 360) + 360) % 360;
  return n;
}

function chooseFps(stream: Json): { fps: Rational; vfr: boolean } {
  const r = parseRational(str(stream.r_frame_rate));
  const avg = parseRational(str(stream.avg_frame_rate));
  let fps: Rational | null = null;
  let vfr = false;
  if (r && avg) {
    const rv = r.num / r.den, av = avg.num / avg.den;
    // r_frame_rate is the timebase-derived "max" rate; a big gap means VFR.
    vfr = Math.abs(rv - av) / rv > 0.01;
    fps = snapToCommon(avg, 0.004) ?? (vfr ? snapToCommon(r, 0.004) ?? r : avg);
  } else {
    const any = avg ?? r;
    fps = any ? snapToCommon(any, 0.004) ?? any : null;
  }
  if (!fps || fps.num / fps.den > 1000) fps = { num: 30, den: 1 }; // images / broken streams
  return { fps, vfr };
}

export interface ParseContext {
  path: string;
}

/** Normalise raw ffprobe JSON (-show_format -show_streams). Throws if nothing usable. */
export function parseProbe(raw: unknown, ctx: ParseContext): ProbeResult {
  if (!isObj(raw)) throw new Error("ffprobe returned no JSON");
  const format = isObj(raw.format) ? raw.format : {};
  const streams = Array.isArray(raw.streams) ? raw.streams.filter(isObj) : [];
  const ext = extensionOf(ctx.path);
  const formatName = str(format.format_name) ?? "";

  const videoStreams = streams.filter((s) => s.codec_type === "video");
  const attached = (s: Json) => isObj(s.disposition) && num(s.disposition.attached_pic) === 1;
  const realVideo = videoStreams.filter((s) => !attached(s));
  const audioStreams = streams.filter((s) => s.codec_type === "audio");

  const isImageContainer = /image2|_pipe$|png_pipe|jpeg_pipe|webp_pipe|exr_pipe|tiff_pipe|bmp_pipe|svg|dpx|hdr_pipe/.test(formatName);
  const declaredImage = IMPORT_EXTENSIONS.image.includes(ext);

  let kind: ProbeResult["kind"];
  const v = realVideo[0];
  const frameCountRaw = v ? num(v.nb_frames) : undefined;
  if (v && (isImageContainer || declaredImage) && (frameCountRaw === undefined || frameCountRaw <= 1) && ext !== "gif") {
    kind = "image";
  } else if (v && declaredImage && ext === "gif") {
    // Animated GIFs play as video; single-frame GIFs are images.
    kind = frameCountRaw !== undefined && frameCountRaw > 1 ? "video" : "image";
  } else if (v) {
    kind = "video";
  } else if (audioStreams.length > 0) {
    kind = "audio";
  } else {
    throw new Error("No video or audio streams found");
  }

  const fmtDuration = num(format.duration);
  const tags: Record<string, string> = {};
  if (isObj(format.tags)) for (const [k, val] of Object.entries(format.tags)) { const s = str(val); if (s !== undefined) tags[k.toLowerCase()] = s; }

  const result: ProbeResult = {
    formatName,
    durationSec: 0,
    startTimeSec: num(format.start_time) ?? 0,
    bitRate: num(format.bit_rate),
    kind,
    audioStreamCount: audioStreams.length,
    tags,
  };

  if (v) {
    const pixFmt = str(v.pix_fmt) ?? "yuv420p";
    const { fps, vfr } = chooseFps(v);
    const width = num(v.width) ?? 0;
    const height = num(v.height) ?? 0;
    const streamDuration = num(v.duration);
    const durationSec = kind === "image" ? 0 : streamDuration ?? fmtDuration ?? 0;
    let frameCount = frameCountRaw;
    if ((frameCount === undefined || frameCount <= 0) && durationSec > 0) frameCount = Math.round(durationSec * fps.num / fps.den);
    const bitsRaw = num(v.bits_per_raw_sample);
    const bitDepth = bitsRaw && bitsRaw >= 8 && bitsRaw <= 16 ? bitsRaw : bitDepthFromPixFmt(pixFmt);
    const alphaTag = isObj(v.tags) ? str(v.tags.alpha_mode) ?? str(v.tags.ALPHA_MODE) : undefined;
    result.video = {
      codec: normaliseCodec(str(v.codec_name) ?? "unknown"),
      width,
      height,
      fps,
      pixelFormat: pixFmt,
      bitDepth,
      colorSpace: str(v.color_space),
      colorTransfer: str(v.color_transfer),
      colorPrimaries: str(v.color_primaries),
      colorRange: str(v.color_range),
      rotation: rotationFromStream(v),
      hasAlpha: pixFmtHasAlpha(pixFmt) || alphaTag === "1",
      frameCount: kind === "image" ? 1 : frameCount,
      variableFrameRate: kind === "image" ? false : vfr,
      profile: str(v.profile),
      level: num(v.level),
      fieldOrder: str(v.field_order),
      startTimeSec: num(v.start_time) ?? 0,
      codecTag: str(v.codec_tag_string),
    };
    result.durationSec = durationSec;
  }

  const a = audioStreams[0];
  if (a) {
    result.audio = {
      codec: normaliseCodec(str(a.codec_name) ?? "unknown"),
      sampleRate: num(a.sample_rate) ?? 48000,
      channels: num(a.channels) ?? 2,
      channelLayout: str(a.channel_layout),
      startTimeSec: num(a.start_time) ?? 0,
      bitRate: num(a.bit_rate),
    };
    if (kind === "audio") result.durationSec = num(a.duration) ?? fmtDuration ?? 0;
  }
  if (kind !== "image" && result.durationSec <= 0 && fmtDuration) result.durationSec = fmtDuration;
  return result;
}

/** ffprobe codec names → the short names used in VideoStreamInfo.codec. */
export function normaliseCodec(name: string): string {
  switch (name) {
    case "h265": return "hevc";
    case "libdav1d": case "libaom-av1": return "av1";
    default: return name;
  }
}

export async function probeFile(ffprobe: string, filePath: string, signal?: AbortSignal): Promise<ProbeResult> {
  const args = ["-v", "error", "-hide_banner", "-print_format", "json", "-show_format", "-show_streams", filePath];
  const r = await run(ffprobe, args, { signal, timeoutMs: 60_000 });
  if (r.code !== 0) throw new Error(`ffprobe failed: ${stderrTail(r.stderr) || `exit ${r.code}`}`);
  let json: unknown;
  try {
    json = JSON.parse(r.stdout.toString("utf8"));
  } catch {
    throw new Error("ffprobe returned invalid JSON");
  }
  return parseProbe(json, { path: filePath });
}

/** Is this image decodable directly by Chromium (else main converts it)? */
export const isBrowserImage = (path: string): boolean => BROWSER_IMAGE_EXTENSIONS.includes(extensionOf(path));

export { fromDecimal };
