import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  JpegSplitter, conformArgs, parseGlobalMotions, parseShowinfoTime, proxyPlan, thumbnailArgs, thumbnailStripArgs,
} from "../src/main/args";
import { parseEncoderList } from "../src/export/encoder-catalog";
import { parseFontFamilies } from "../src/main/fonts";
import { computePeaks } from "../src/main/media-tools";
import { ProgressParser, run } from "../src/main/ffmpeg";
import { EngineCache, fileKey, safeKey } from "../src/main/cache";
import { FFMPEG, HAS_FFMPEG, fixtures, tmpDir } from "./helpers";

describe("ffmpeg argument builders", () => {
  it("seeks before the input for thumbnails and scales to an even height", () => {
    const a = thumbnailArgs({ path: "/v.mp4", timeSec: 12.5, height: 91, hdr: false });
    expect(a.indexOf("-ss")).toBeLessThan(a.indexOf("-i"));
    expect(a).toContain("scale=-2:92:flags=bilinear");
    expect(a[a.length - 1]).toBe("pipe:1");
    const hdr = thumbnailArgs({ path: "/v.mp4", timeSec: 0, height: 90, hdr: true });
    expect(hdr.join(" ")).toContain("tonemap=tonemap=hable");
  });
  it("only decodes keyframes for strips and throttles by interval", () => {
    const a = thumbnailStripArgs({ path: "/v.mp4", height: 72, hdr: false, durationSec: 600, maxFrames: 100 });
    expect(a.slice(a.indexOf("-skip_frame"), a.indexOf("-skip_frame") + 2)).toEqual(["-skip_frame", "nokey"]);
    expect(a.join(" ")).toContain("gte(t-prev_selected_t\\,6.000)");
  });
  it("conforms audio with gap filling and origin trim", () => {
    const a = conformArgs({ path: "/a.mov", streamIndex: 1, sampleRate: 48000, trimStartSec: 1.4, outPath: "/o.f32" }).join(" ");
    expect(a).toContain("-map 0:a:1");
    expect(a).toContain("aresample=48000:async=1:first_pts=0,atrim=start=1.400000,asetpts=PTS-STARTPTS");
    expect(a).toContain("-c:a pcm_f32le -f f32le");
  });
  it("plans proxies by codec, bit depth, alpha and available encoders", () => {
    const common = { path: "/v.mov", outPath: "/p.mp4", width: 3840, height: 2160, hdr: false };
    const nv = proxyPlan({ ...common, scale: 0.5, bitDepth: 8, hasAlpha: false, codec: "h264", available: new Set(["h264_nvenc", "hevc_nvenc"]) });
    expect(nv.encoder).toBe("h264_nvenc");
    expect(nv.args.join(" ")).toContain("scale=1920:1080");
    expect(nv.args.join(" ")).toContain("-bf 0");
    expect(nv.args.join(" ")).toContain("-g 15");
    const ten = proxyPlan({ ...common, scale: 0.25, bitDepth: 10, hasAlpha: false, codec: "hevc", available: new Set(["hevc_nvenc"]) });
    expect(ten.encoder).toBe("hevc_nvenc");
    expect(ten.args.join(" ")).toContain("main10");
    const mac = proxyPlan({ ...common, scale: 1, bitDepth: 10, hasAlpha: false, codec: "hevc", available: new Set(["hevc_videotoolbox"]) });
    expect(mac.encoder).toBe("hevc_videotoolbox");
    const sw = proxyPlan({ ...common, scale: 1, bitDepth: 10, hasAlpha: false, codec: "hevc", available: new Set() });
    expect(sw.encoder).toBe("libx265");
    const linux = proxyPlan({ ...common, scale: 1, bitDepth: 10, hasAlpha: false, codec: "av1", available: new Set(["av1_vaapi"]) });
    expect(linux.encoder).toBe("av1_vaapi");
    expect(linux.args.join(" ")).toContain("-vaapi_device /dev/dri/renderD128");
    expect(linux.args.join(" ")).toContain("hwupload");
    const alpha = proxyPlan({ ...common, scale: 0.5, bitDepth: 10, hasAlpha: true, codec: "hevc", available: new Set(["hevc_nvenc"]) });
    expect(alpha.encoder).toBe("libvpx-vp9");
    expect(alpha.container).toBe("webm");
    // 8K H.264 can't go through NVENC (4096 limit): falls to x264.
    const big = proxyPlan({ ...common, width: 7680, height: 4320, scale: 1, bitDepth: 8, hasAlpha: false, codec: "h264", available: new Set(["h264_nvenc"]) });
    expect(big.encoder).toBe("libx264");
  });
});

describe("output parsers", () => {
  it("splits an MJPEG stream", () => {
    const jpeg = (n: number) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, n, n, 0xff, 0x00, n, 0xff, 0xd9]);
    const s = new JpegSplitter();
    const all = Buffer.concat([jpeg(1), jpeg(2), jpeg(3)]);
    s.push(all.subarray(0, 7));
    s.push(all.subarray(7, 20));
    s.push(all.subarray(20));
    expect(s.frames.length).toBe(3);
    expect(s.frames[1]![4]).toBe(2);
  });
  it("reads showinfo pts", () => {
    expect(parseShowinfoTime("[Parsed_showinfo_2 @ 0x55] n:   3 pts:  90000 pts_time:3.5   duration:...")).toBe(3.5);
    expect(parseShowinfoTime("frame= 10 fps=0")).toBeNull();
  });
  it("parses ffmpeg -encoders", () => {
    const text = "Encoders:\n V..... = Video\n ------\n V....D libx264              libx264 H.264\n V....D h264_nvenc           NVIDIA NVENC H.264 encoder (codec h264)\n A....D aac                  AAC\n";
    const set = parseEncoderList(text);
    expect([...set]).toEqual(["libx264", "h264_nvenc", "aac"]);
  });
  it("parses vid.stab global motions", () => {
    const text = "0 0 0 0 0 1\n# no fields\n0 14.4 -6.6 0.0096 4.0 0\n#\t\t 6.3 3\n0 -7.0 -7.3 0.027 0.87 0\n";
    expect(parseGlobalMotions(text)).toEqual([
      { dx: 0, dy: 0, angle: 0, zoom: 0 },
      { dx: 14.4, dy: -6.6, angle: 0.0096, zoom: 4.0 },
      { dx: -7.0, dy: -7.3, angle: 0.027, zoom: 0.87 },
    ]);
  });
  it("parses -progress blocks", () => {
    const got: number[] = [];
    const p = new ProgressParser((b) => got.push(b.outTimeSec));
    for (const l of ["frame=10", "out_time_us=1500000", "speed=2.5x", "progress=continue", "out_time_us=3000000", "progress=end"]) p.line(l);
    expect(got).toEqual([1.5, 3]);
  });
  it("reads font family names from a real font file", () => {
    const candidates = ["/usr/share/fonts", "C:\\Windows\\Fonts", "/System/Library/Fonts"];
    let file: string | null = null;
    const walk = (d: string, depth = 0): void => {
      if (file || depth > 3) return;
      let entries: fs.Dirent[] = [];
      try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p, depth + 1);
        else if (/\.(ttf|otf)$/i.test(e.name)) { file = p; return; }
      }
    };
    for (const c of candidates) walk(c);
    if (!file) return; // no fonts on this machine
    const names = parseFontFamilies(fs.readFileSync(file));
    expect(names.length).toBeGreaterThan(0);
    expect(names[0]!.length).toBeGreaterThan(1);
  });
});

describe("cache keys", () => {
  it("sanitises keys and hashes file identity", () => {
    expect(safeKey("../../etc/passwd")).toBe("______etc_passwd");
    expect(fileKey("/a/b.mp4", 10, 1000)).toHaveLength(24);
    expect(fileKey("/a/b.mp4", 10, 1000)).not.toBe(fileKey("/a/b.mp4", 11, 1000));
    const c = new EngineCache(path.join(tmpDir(), "cache"));
    expect(c.isTempPath(path.join(c.dir("temp"), "x.f32"))).toBe(true);
    expect(c.isTempPath(path.join(c.dir("temp"), "..", "..", "x"))).toBe(false);
  });
});

describe("peaks", () => {
  it("computes min/max buckets over both channels", async () => {
    const sr = 48000;
    const frames = sr / 10; // 0.1 s → 100 buckets
    const pcm = new Float32Array(frames * 2);
    for (let i = 0; i < frames; i++) { pcm[i * 2] = i < frames / 2 ? 0.5 : -0.25; pcm[i * 2 + 1] = i < frames / 2 ? -0.5 : 0.25; }
    const dir = tmpDir();
    const pcmPath = path.join(dir, "peaks-test.f32");
    const peaksPath = path.join(dir, "peaks-test.peaks");
    fs.writeFileSync(pcmPath, Buffer.from(pcm.buffer));
    const n = await computePeaks(pcmPath, peaksPath, sr);
    expect(n).toBe(frames);
    const raw = fs.readFileSync(peaksPath);
    const peaks = new Int16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
    expect(peaks.length).toBe(200);
    const q = (v: number) => Math.round(v * 32767);
    expect(peaks[0]).toBe(q(-0.5));
    expect(peaks[1]).toBe(q(0.5));
    expect(peaks[198]).toBe(q(-0.25));
    expect(peaks[199]).toBe(q(0.25));
  });
});

describe.skipIf(!HAS_FFMPEG)("conform (real ffmpeg)", () => {
  it("decodes 44.1k AAC to 48k stereo float aligned at 0", async () => {
    const out = path.join(tmpDir(), "conform-test.f32");
    const r = await run(FFMPEG!, conformArgs({ path: fixtures.h264WithAudio(), streamIndex: 0, sampleRate: 48000, trimStartSec: 0, outPath: out }));
    expect(r.code, r.stderr).toBe(0);
    const frames = fs.statSync(out).size / 8;
    // 2 s of audio at 48 kHz, within one AAC frame of slack.
    expect(Math.abs(frames - 96000)).toBeLessThan(2048);
  });
});
