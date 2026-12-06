/** Static facts about every FFmpeg encoder the engine knows how to drive. */
import type { EncoderInfo } from "@apex/contract";

type Catalog = Record<string, Omit<EncoderInfo, "id">>;

export const ENCODER_CATALOG: Catalog = {
  h264_nvenc: { label: "H.264 (NVIDIA NVENC)", codec: "h264", hardware: true, containers: ["mp4", "mov", "mkv"], maxWidth: 4096, maxHeight: 4096, maxFps: 240, tenBit: false, alpha: false },
  hevc_nvenc: { label: "HEVC / H.265 (NVIDIA NVENC)", codec: "hevc", hardware: true, containers: ["mp4", "mov", "mkv"], maxWidth: 8192, maxHeight: 8192, maxFps: 240, tenBit: true, alpha: false },
  av1_nvenc: { label: "AV1 (NVIDIA NVENC)", codec: "av1", hardware: true, containers: ["mp4", "mkv", "webm"], maxWidth: 8192, maxHeight: 8192, maxFps: 240, tenBit: true, alpha: false },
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

export const encoderInfo = (id: string, overrides: Partial<EncoderInfo> = {}): EncoderInfo | null => {
  const c = ENCODER_CATALOG[id];
  return c ? { id, ...c, ...overrides } : null;
};

/** Software encoder to fall back to when a hardware one is unavailable. */
export const SOFTWARE_FALLBACK: Record<string, string> = {
  h264_nvenc: "libx264",
  hevc_nvenc: "libx265",
  av1_nvenc: "libsvtav1",
};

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
