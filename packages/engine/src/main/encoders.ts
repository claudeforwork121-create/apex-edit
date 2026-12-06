/** Detect which encoders this FFmpeg build (and GPU) can actually use. */
import type { EncoderInfo } from "@apex/contract";
import { ENCODER_CATALOG, NVENC_IDS, encoderInfo, parseEncoderList } from "../export/encoder-catalog";
import { run } from "./ffmpeg";

export interface EncoderDetection {
  infos: EncoderInfo[];
  usable: Set<string>;
  hwaccels: string[];
}

/** One-frame test encode; NVENC is listed by every GPL build but needs a real GPU. */
async function testEncode(ffmpeg: string, encoder: string, extra: string[]): Promise<boolean> {
  const args = [
    "-hide_banner", "-loglevel", "error", "-nostdin",
    "-f", "lavfi", "-i", "color=c=black:s=256x256:r=30",
    "-frames:v", "1", "-c:v", encoder, ...extra, "-f", "null", "-",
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

  await Promise.all(NVENC_IDS.filter((id) => listed.has(id)).map(async (id) => {
    if (!(await testEncode(ffmpeg, id, []))) return;
    usable.add(id);
    // 10-bit support differs by GPU generation (H.264 10-bit needs Blackwell).
    const profile = id === "h264_nvenc" ? ["-profile:v", "high10"] : id === "hevc_nvenc" ? ["-profile:v", "main10"] : [];
    const tenBit = await testEncode(ffmpeg, id, ["-pix_fmt", "p010le", ...profile]);
    overrides.set(id, { tenBit });
  }));

  for (const id of Object.keys(ENCODER_CATALOG)) {
    if (NVENC_IDS.includes(id as (typeof NVENC_IDS)[number])) continue;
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
