/**
 * Static facts about every FFmpeg encoder the engine can drive, on every
 * platform: NVENC (Windows/Linux NVIDIA), VideoToolbox (macOS), Quick Sync
 * (Intel), AMF (AMD, Windows) and VAAPI (Linux Intel/AMD), plus CPU encoders.
 */
import type { EncoderInfo } from "@apex/contract";

type Catalog = Record<string, Omit<EncoderInfo, "id">>;
type Codec = EncoderInfo["codec"];

const hw = (label: string, codec: Codec, containers: EncoderInfo["containers"], max: number, tenBit: boolean): Omit<EncoderInfo, "id"> =>
  ({ label, codec, hardware: true, containers, maxWidth: max, maxHeight: max, maxFps: 240, tenBit, alpha: false });

export const ENCODER_CATALOG: Catalog = {
  // NVIDIA
  h264_nvenc: hw("H.264 (NVIDIA NVENC)", "h264", ["mp4", "mov", "mkv"], 4096, false),
  hevc_nvenc: hw("HEVC / H.265 (NVIDIA NVENC)", "hevc", ["mp4", "mov", "mkv"], 8192, true),
  av1_nvenc: hw("AV1 (NVIDIA NVENC)", "av1", ["mp4", "mkv", "webm"], 8192, true),
  // Apple
  h264_videotoolbox: hw("H.264 (Apple VideoToolbox)", "h264", ["mp4", "mov", "mkv"], 4096, false),
  hevc_videotoolbox: hw("HEVC / H.265 (Apple VideoToolbox)", "hevc", ["mp4", "mov", "mkv"], 8192, true),
  prores_videotoolbox: { label: "Apple ProRes (VideoToolbox)", codec: "prores", hardware: true, containers: ["mov", "mkv"], maxWidth: 8192, maxHeight: 4320, maxFps: 240, tenBit: true, alpha: true },
  // Intel Quick Sync
  h264_qsv: hw("H.264 (Intel Quick Sync)", "h264", ["mp4", "mov", "mkv"], 4096, false),
  hevc_qsv: hw("HEVC / H.265 (Intel Quick Sync)", "hevc", ["mp4", "mov", "mkv"], 8192, true),
  av1_qsv: hw("AV1 (Intel Quick Sync)", "av1", ["mp4", "mkv", "webm"], 8192, true),
  // AMD (Windows)
  h264_amf: hw("H.264 (AMD AMF)", "h264", ["mp4", "mov", "mkv"], 4096, false),
  hevc_amf: hw("HEVC / H.265 (AMD AMF)", "hevc", ["mp4", "mov", "mkv"], 8192, true),
  av1_amf: hw("AV1 (AMD AMF)", "av1", ["mp4", "mkv", "webm"], 8192, true),
  // VAAPI (Linux Intel/AMD)
  h264_vaapi: hw("H.264 (VAAPI)", "h264", ["mp4", "mov", "mkv"], 4096, false),
  hevc_vaapi: hw("HEVC / H.265 (VAAPI)", "hevc", ["mp4", "mov", "mkv"], 8192, true),
  av1_vaapi: hw("AV1 (VAAPI)", "av1", ["mp4", "mkv", "webm"], 8192, true),
  // CPU
  libx264: { label: "H.264 (x264, CPU)", codec: "h264", hardware: false, containers: ["mp4", "mov", "mkv"], maxWidth: 8192, maxHeight: 4320, maxFps: 300, tenBit: false, alpha: false },
  libx265: { label: "HEVC / H.265 (x265, CPU)", codec: "hevc", hardware: false, containers: ["mp4", "mov", "mkv"], maxWidth: 8192, maxHeight: 4320, maxFps: 300, tenBit: true, alpha: false },
  libsvtav1: { label: "AV1 (SVT-AV1, CPU)", codec: "av1", hardware: false, containers: ["mp4", "mkv", "webm"], maxWidth: 8192, maxHeight: 4320, maxFps: 240, tenBit: true, alpha: false },
  "libvpx-vp9": { label: "VP9 (libvpx, CPU)", codec: "vp9", hardware: false, containers: ["webm", "mkv", "mp4"], maxWidth: 8192, maxHeight: 4320, maxFps: 240, tenBit: true, alpha: true },
  prores_ks: { label: "Apple ProRes", codec: "prores", hardware: false, containers: ["mov", "mkv"], maxWidth: 8192, maxHeight: 4320, maxFps: 240, tenBit: true, alpha: true },
  dnxhd: { label: "Avid DNxHR", codec: "dnxhr", hardware: false, containers: ["mov", "mxf", "mkv"], maxWidth: 8192, maxHeight: 4320, maxFps: 240, tenBit: true, alpha: false },
  png: { label: "PNG image sequence", codec: "png", hardware: false, containers: ["png-sequence", "mov", "mkv"], maxWidth: 16384, maxHeight: 16384, maxFps: 240, tenBit: true, alpha: true },
  gif: { label: "Animated GIF", codec: "gif", hardware: false, containers: ["gif"], maxWidth: 4096, maxHeight: 4096, maxFps: 50, tenBit: false, alpha: false },
};

export const NVENC_IDS = ["h264_nvenc", "hevc_nvenc", "av1_nvenc"] as const;

/** Hardware encoders need a real device; they are verified with a 1-frame test encode. */
export const HARDWARE_IDS = Object.entries(ENCODER_CATALOG).filter(([, c]) => c.hardware).map(([id]) => id);

/** Preference order per codec: NVIDIA, Apple, Intel, AMD, VAAPI, then CPU. */
export const CODEC_CHAIN: Partial<Record<Codec, string[]>> = {
  h264: ["h264_nvenc", "h264_videotoolbox", "h264_qsv", "h264_amf", "h264_vaapi", "libx264"],
  hevc: ["hevc_nvenc", "hevc_videotoolbox", "hevc_qsv", "hevc_amf", "hevc_vaapi", "libx265"],
  av1: ["av1_nvenc", "av1_qsv", "av1_amf", "av1_vaapi", "libsvtav1"],
  prores: ["prores_ks", "prores_videotoolbox"],
  vp9: ["libvpx-vp9"],
  dnxhr: ["dnxhd"],
  png: ["png"],
  gif: ["gif"],
};

export const encoderInfo = (id: string, overrides: Partial<EncoderInfo> = {}): EncoderInfo | null => {
  const c = ENCODER_CATALOG[id];
  return c ? { id, ...c, ...overrides } : null;
};

export const codecOf = (id: string): Codec | null => ENCODER_CATALOG[id]?.codec ?? null;

export const isHardware = (id: string): boolean => !!ENCODER_CATALOG[id]?.hardware;

/**
 * Pick the encoder to actually use: the requested one if usable, else the best
 * usable encoder for the same codec (so an NVENC preset works on a Mac via
 * VideoToolbox, or on any PC via the CPU encoder). Hardware is preferred only
 * when the request was for hardware; a CPU request stays on the CPU.
 */
export function resolveEncoder(requested: string, usable: ReadonlySet<string>, needTenBit = false, tenBitOk?: (id: string) => boolean):
  { id: string; substituted: boolean; note?: string } {
  const ok = (id: string) => usable.has(id) && (!needTenBit || (tenBitOk ? tenBitOk(id) : !!ENCODER_CATALOG[id]?.tenBit));
  if (ok(requested)) return { id: requested, substituted: false };
  const codec = codecOf(requested);
  const chain = codec ? CODEC_CHAIN[codec] ?? [] : [];
  const wantHw = isHardware(requested);
  const ordered = wantHw ? chain : [...chain.filter((id) => !isHardware(id)), ...chain.filter(isHardware)];
  for (const id of ordered) {
    if (ok(id)) {
      const from = ENCODER_CATALOG[requested]?.label ?? requested;
      const to = ENCODER_CATALOG[id]?.label ?? id;
      return { id, substituted: true, note: `${from} isn't available on this machine; using ${to}` };
    }
  }
  // Nothing usable for this codec (e.g. no FFmpeg yet): keep the request so the
  // error message names the encoder the user picked.
  return { id: requested, substituted: false };
}

/** Parse `ffmpeg -encoders` output into the set of encoder names. */
export function parseEncoderList(text: string): Set<string> {
  const out = new Set<string>();
  let started = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*-{3,}/.test(line)) { started = true; continue; }
    if (!started) continue;
    const m = /^\s*([VAS.][F.][S.][X.][B.][D.])\s+(\S+)/.exec(line);
    if (m) out.add(m[2]!);
  }
  return out;
}

/** Default VAAPI render node on Linux. */
export const VAAPI_DEVICE = "/dev/dri/renderD128";
