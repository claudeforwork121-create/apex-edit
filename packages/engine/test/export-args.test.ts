import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ExportJob } from "@apex/contract";
import { buildExportArgs, encoderPixFmt, gopFrames, rawInputFormatFor, sequencePattern } from "../src/export/ffmpeg-args";
import { EXPORT_PRESETS } from "../src/export/presets";
import type { ExportSessionSpec } from "../src/bridge/channels";
import { FFMPEG, FFPROBE, HAS_FFMPEG, hasEncoder, tmpDir } from "./helpers";

const job = (preset: (typeof EXPORT_PRESETS)[number], outputPath = "/out/export.mp4"): ExportJob => ({
  ...preset.job, sequenceId: "seq", outputPath, range: { start: 0, end: 705_600_000 },
});

const argAfter = (args: string[], flag: string, nth = 0): string | undefined => {
  let seen = 0;
  for (let i = 0; i < args.length - 1; i++) if (args[i] === flag && seen++ === nth) return args[i + 1];
  return undefined;
};

describe("export presets", () => {
  it("keeps the stub's five presets first and has unique ids", () => {
    expect(EXPORT_PRESETS.slice(0, 5).map((p) => p.id)).toEqual(["yt-4k120-hevc", "4k60-h264", "1080p60-h264", "4k-av1", "prores-422hq"]);
    expect(new Set(EXPORT_PRESETS.map((p) => p.id)).size).toBe(EXPORT_PRESETS.length);
    expect(EXPORT_PRESETS.length).toBeGreaterThan(5);
  });
});

describe("buildExportArgs — every preset", () => {
  for (const preset of EXPORT_PRESETS) {
    it(`${preset.id}: raw and stream-copy inputs produce a valid command`, () => {
      const v = preset.job.video;
      const a = preset.job.audio;
      const specs: ExportSessionSpec[] = [];
      const outExt = v ? (v.container === "png-sequence" ? "png" : v.container) : "wav";
      const j = job(preset, `/out/export.${outExt}`);
      if (v) {
        specs.push({ job: j, video: { kind: "raw", pixFmt: rawInputFormatFor(v), width: v.width, height: v.height }, audioPcmPath: a ? "/tmp/a.f32" : undefined, totalFrames: 60 });
        if (v.encoderId.endsWith("_nvenc")) specs.push({ job: j, video: { kind: "mkv" }, audioPcmPath: a ? "/tmp/a.f32" : undefined, totalFrames: 60 });
      } else {
        specs.push({ job: j, audioPcmPath: "/tmp/a.f32", totalFrames: 0 });
      }
      for (const spec of specs) {
        const { args, outputPath } = buildExportArgs(spec);
        expect(args[args.length - 1]).toBe(outputPath);
        expect(args).toContain("-progress");
        if (v && spec.video) {
          expect(argAfter(args, "-i")).toBe("pipe:0");
          if (spec.video.kind === "mkv") {
            expect(argAfter(args, "-c:v")).toBe("copy");
          } else {
            expect(argAfter(args, "-c:v")).toBe(v.encoderId);
            if (v.encoderId !== "gif") expect(argAfter(args, "-pix_fmt", 1)).toBe(encoderPixFmt(v));
            expect(argAfter(args, "-video_size")).toBe(`${v.width}x${v.height}`);
            expect(argAfter(args, "-framerate")).toBe(`${v.fps.num}/${v.fps.den}`);
          }
          const muxer = argAfter(args, "-f", args.filter((x) => x === "-f").length - 1);
          expect(muxer).toBe({ mp4: "mp4", mov: "mov", mkv: "matroska", webm: "webm", mxf: "mxf", gif: "gif", "png-sequence": "image2" }[v.container]);
          if (v.colorSpace === "rec2020-pq") expect(argAfter(args, "-color_trc")).toBe("smpte2084");
          if (v.colorSpace === "rec2020-hlg") expect(argAfter(args, "-color_trc")).toBe("arib-std-b67");
          if (v.encoderId === "hevc_nvenc" && (v.container === "mp4" || v.container === "mov")) expect(argAfter(args, "-tag:v")).toBe("hvc1");
        }
        if (a && v && v.container !== "gif" && v.container !== "png-sequence") {
          expect(args).toContain("-c:a");
          expect(args).toContain("1:a:0");
        }
        if (!v) expect(argAfter(args, "-i")).toBe("/tmp/a.f32");
      }
    });
  }

  it("maps NVENC presets and rate control", () => {
    const p = EXPORT_PRESETS.find((x) => x.id === "yt-4k120-hevc")!;
    const { args } = buildExportArgs({ job: job(p), video: { kind: "raw", pixFmt: "nv12", width: 3840, height: 2160 }, totalFrames: 1 });
    expect(argAfter(args, "-preset")).toBe("p6");
    expect(argAfter(args, "-rc")).toBe("vbr");
    expect(argAfter(args, "-b:v")).toBe("120000k");
    expect(argAfter(args, "-maxrate")).toBe("160000k");
    expect(argAfter(args, "-g")).toBe("120");
    expect(gopFrames({ fps: { num: 120000, den: 1001 }, keyframeIntervalSec: 1 })).toBe(120);
  });

  it("falls back for audio codecs a container can't hold", () => {
    const p = EXPORT_PRESETS.find((x) => x.id === "4k-av1")!; // opus
    const asMov: ExportJob = { ...job(p), video: { ...p.job.video!, container: "mov" } };
    const r = buildExportArgs({ job: asMov, video: { kind: "mkv" }, audioPcmPath: "/a.f32", totalFrames: 1 });
    expect(argAfter(r.args, "-c:a")).toBe("aac");
    expect(r.notes.join(" ")).toMatch(/Opus/);
  });

  it("builds image-sequence patterns", () => {
    expect(sequencePattern("C:\\out\\frame.png")).toBe("C:\\out\\frame_%06d.png");
    expect(sequencePattern("/out/shot_%04d.png")).toBe("/out/shot_%04d.png");
  });

  it("picks raw input formats that avoid CPU colour conversion", () => {
    const byId = (id: string) => EXPORT_PRESETS.find((x) => x.id === id)!.job.video!;
    expect(rawInputFormatFor(byId("yt-4k120-hevc"))).toBe("nv12");
    expect(rawInputFormatFor(byId("4k-av1"))).toBe("p010le");
    expect(rawInputFormatFor(byId("prores-422hq"))).toBe("yuv422p10le");
    expect(rawInputFormatFor(byId("prores-4444"))).toBe("rgba64le");
    expect(rawInputFormatFor(byId("png-sequence"))).toBe("rgba64le");
    expect(rawInputFormatFor(byId("gif-720p"))).toBe("rgba");
  });
});

/** Raw frame bytes for a flat grey frame in the given format. */
function rawFrame(fmt: string, w: number, h: number, shade: number): Buffer {
  switch (fmt) {
    case "nv12": { const b = Buffer.alloc(w * h * 1.5, 128); b.fill(shade, 0, w * h); return b; }
    case "p010le": { const b = Buffer.alloc(w * h * 3); for (let i = 0; i < w * h * 1.5; i++) b.writeUInt16LE(((i < w * h ? shade : 128) << 2) << 6, i * 2); return b; }
    case "yuv422p10le": { const b = Buffer.alloc(w * h * 4); for (let i = 0; i < w * h * 2; i++) b.writeUInt16LE(i < w * h ? shade << 2 : 512, i * 2); return b; }
    case "rgba64le": { const b = Buffer.alloc(w * h * 8); for (let i = 0; i < w * h * 4; i++) b.writeUInt16LE((i % 4 === 3 ? 255 : shade) * 257, i * 2); return b; }
    default: { const b = Buffer.alloc(w * h * 4, shade); for (let i = 3; i < b.length; i += 4) b[i] = 255; return b; }
  }
}

describe.skipIf(!HAS_FFMPEG)("buildExportArgs — real ffmpeg encodes (software presets)", () => {
  const SOFT = EXPORT_PRESETS.filter((p) => p.job.video && !p.job.video.encoderId.endsWith("_nvenc") && hasEncoder(p.job.video.encoderId));
  const audioPath = path.join(tmpDir(), "export-audio.f32");
  fs.writeFileSync(audioPath, Buffer.alloc(48000 * 2 * 4 * 0.2)); // 0.2 s silence
  for (const preset of SOFT) {
    it(`${preset.id} encodes 6 frames`, () => {
      const v = { ...preset.job.video!, width: 256, height: 144, fps: { num: 30, den: 1 } };
      const ext = v.container === "png-sequence" ? "png" : v.container;
      const out = path.join(tmpDir(), `export_${preset.id}.${ext}`);
      const j: ExportJob = { ...preset.job, video: v, sequenceId: "s", outputPath: out, range: { start: 0, end: 705_600_000 / 5 } };
      const fmt = rawInputFormatFor(v);
      const spec: ExportSessionSpec = { job: j, video: { kind: "raw", pixFmt: fmt, width: 256, height: 144 }, audioPcmPath: preset.job.audio ? audioPath : undefined, totalFrames: 6 };
      const { args, outputPath } = buildExportArgs(spec);
      const input = Buffer.concat(Array.from({ length: 6 }, (_, i) => rawFrame(fmt, 256, 144, 40 + i * 30)));
      const r = spawnSync(FFMPEG!, args, { input, encoding: "buffer", maxBuffer: 1 << 26 });
      expect(r.status, r.stderr.toString()).toBe(0);
      const target = outputPath.includes("%") ? outputPath.replace(/%0?(\d*)d/, (_m, w: string) => "0".repeat(Math.max(1, Number(w || 1)))) : outputPath;
      expect(fs.existsSync(target)).toBe(true);
      if (!outputPath.includes("%")) {
        const p = spawnSync(FFPROBE!, ["-v", "error", "-show_entries", "stream=codec_type,codec_name", "-of", "csv=p=0", target], { encoding: "utf8" });
        expect(p.status).toBe(0);
        expect(p.stdout).toContain("video");
      }
    }, 60_000);
  }
});
