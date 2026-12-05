/** Test helpers: locate ffmpeg/ffprobe and generate tiny media fixtures on the fly. */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function which(bin: string): string | null {
  const r = spawnSync(process.platform === "win32" ? "where" : "which", [bin], { encoding: "utf8" });
  if (r.status !== 0) return null;
  return r.stdout.split(/\r?\n/)[0]?.trim() || null;
}

export const FFMPEG = process.env.APEX_FFMPEG ?? which("ffmpeg");
export const FFPROBE = process.env.APEX_FFPROBE ?? which("ffprobe");
export const HAS_FFMPEG = !!FFMPEG && !!FFPROBE;

export function hasEncoder(name: string): boolean {
  if (!FFMPEG) return false;
  const r = spawnSync(FFMPEG, ["-hide_banner", "-encoders"], { encoding: "utf8" });
  return r.stdout.includes(` ${name} `);
}

let tmpRoot: string | null = null;
export function tmpDir(): string {
  if (!tmpRoot) tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "apex-engine-test-"));
  return tmpRoot;
}

/** Generate a fixture with ffmpeg (cached per name for the test run). */
export function fixture(name: string, args: string[]): string {
  const out = path.join(tmpDir(), name);
  if (fs.existsSync(out)) return out;
  if (!FFMPEG) throw new Error("ffmpeg missing");
  execFileSync(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", ...args, out], { stdio: "pipe" });
  return out;
}

export const fixtures = {
  h264WithAudio: () => fixture("h264_aac.mp4", [
    "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=2",
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=2",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "15", "-c:a", "aac", "-shortest",
  ]),
  hevc10: () => fixture("hevc10.mp4", [
    "-f", "lavfi", "-i", "testsrc2=s=320x180:r=60000/1001:d=1",
    "-c:v", "libx265", "-pix_fmt", "yuv420p10le", "-x265-params", "log-level=error",
    "-color_primaries", "bt2020", "-color_trc", "smpte2084", "-colorspace", "bt2020nc", "-tag:v", "hvc1",
  ]),
  png: () => fixture("still.png", ["-f", "lavfi", "-i", "color=c=red:s=64x48", "-frames:v", "1"]),
  wav: () => fixture("tone.wav", ["-f", "lavfi", "-i", "sine=frequency=1000:sample_rate=48000:duration=1", "-ac", "2"]),
  rotated: () => {
    const src = fixture("rotated_src.mp4", ["-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=1", "-c:v", "libx264"]);
    return fixture("rotated.mp4", ["-display_rotation", "90", "-i", src, "-c", "copy"]);
  },
};
