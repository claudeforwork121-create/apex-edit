/** Detect which encoders this FFmpeg build (and GPU) can actually use. */
import type { EncoderInfo } from "@apex/contract";
import { ENCODER_CATALOG, HARDWARE_IDS, VAAPI_DEVICE, encoderInfo, parseEncoderList } from "../export/encoder-catalog";
import { encoderFamily } from "../export/ffmpeg-args";
import { run } from "./ffmpeg";

export interface EncoderDetection {
  infos: EncoderInfo[];
  usable: Set<string>;
  hwaccels: string[];
}

/**
 * One-frame test encode. Hardware encoders are listed by every full build but
 * need the matching GPU/driver (NVENC, VideoToolbox, Quick Sync, AMF, VAAPI).
 */
async function testEncode(ffmpeg: string, encoder: string, extra: string[], tenBit = false): Promise<boolean> {
  const vaapi = encoderFamily(encoder) === "vaapi";
  const fmt = tenBit ? "p010le" : "nv12";
  const args = [
    "-hide_banner", "-loglevel", "error", "-nostdin",
    ...(vaapi ? ["-vaapi_device", VAAPI_DEVICE] : []),
    "-f", "lavfi", "-i", "color=c=black:s=256x256:r=30",
    "-frames:v", "1",
    ...(vaapi ? ["-vf", `format=${fmt},hwupload`] : encoderFamily(encoder) === "cpu" ? [] : ["-pix_fmt", fmt]),
    "-c:v", encoder, ...extra, "-f", "null", "-",
  ];
  try {
    const r = await run(ffmpeg, args, { timeoutMs: 20_000 });
    return r.code === 0;
  } catch {
    return false;
  }
}

export async function detectEncoders(ffmpeg: string): Promise<EncoderDetection> {
  let listed = new Set<string>();
  try {
    const r = await run(ffmpeg, ["-hide_banner", "-encoders"], { timeoutMs: 15_000 });
    listed = parseEncoderList(r.stdout.toString("utf8"));
  } catch {
    return { infos: [], usable: new Set(), hwaccels: [] };
  }

  const usable = new Set<string>();
  const overrides = new Map<string, Partial<EncoderInfo>>();

  // Test hardware encoders one family at a time (some drivers dislike parallel sessions).
  for (const id of HARDWARE_IDS.filter((x) => listed.has(x))) {
    if (id === "prores_videotoolbox") {
      if (await testEncode(ffmpeg, id, ["-profile:v", "hq"])) usable.add(id);
      continue;
    }
    if (!(await testEncode(ffmpeg, id, []))) continue;
    usable.add(id);
    if (!ENCODER_CATALOG[id]?.tenBit && !id.startsWith("h264_")) continue;
    // 10-bit support differs by GPU generation (H.264 10-bit needs NVIDIA Blackwell).
    const profile = id.startsWith("h264_") ? ["-profile:v", "high10"] : id.startsWith("hevc_") ? ["-profile:v", "main10"] : [];
    overrides.set(id, { tenBit: await testEncode(ffmpeg, id, profile, true) });
  }

  for (const id of Object.keys(ENCODER_CATALOG)) {
    if (ENCODER_CATALOG[id]?.hardware) continue;
    if (listed.has(id)) usable.add(id);
  }
  if (usable.has("libx264")) {
    // Many builds ship an 8-bit-only x264.
    overrides.set("libx264", { tenBit: await testEncode(ffmpeg, "libx264", ["-pix_fmt", "yuv420p10le"]) });
  }

  const infos: EncoderInfo[] = [];
  for (const id of Object.keys(ENCODER_CATALOG)) {
    if (!usable.has(id)) continue;
    const info = encoderInfo(id, overrides.get(id));
    if (info) infos.push(info);
  }
  // `-hwaccel auto` picks whatever decoder hardware initialises and silently
  // falls back to software, so it is always safe to pass.
  return { infos, usable, hwaccels: ["auto"] };
}
