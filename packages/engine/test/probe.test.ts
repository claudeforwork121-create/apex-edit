import { describe, expect, it } from "vitest";
import { bitDepthFromPixFmt, parseProbe, pixFmtHasAlpha, probeFile, rotationFromStream } from "../src/main/probe";
import { parseRational, snapToCommon } from "../src/core/rational";
import { FFPROBE, HAS_FFMPEG, fixtures } from "./helpers";

describe("rational parsing", () => {
  it("parses ffprobe rationals and snaps to common rates", () => {
    expect(parseRational("30000/1001")).toEqual({ num: 30000, den: 1001 });
    expect(parseRational("120/1")).toEqual({ num: 120, den: 1 });
    expect(parseRational("0/0")).toBeNull();
    expect(parseRational("29.97")).toEqual({ num: 30000, den: 1001 });
    expect(snapToCommon({ num: 11988, den: 100 })).toEqual({ num: 120000, den: 1001 });
    expect(snapToCommon({ num: 7, den: 1 })).toBeNull();
  });
});

describe("pixel formats", () => {
  it("derives bit depth", () => {
    expect(bitDepthFromPixFmt("yuv420p")).toBe(8);
    expect(bitDepthFromPixFmt("yuv420p10le")).toBe(10);
    expect(bitDepthFromPixFmt("yuv422p12le")).toBe(12);
    expect(bitDepthFromPixFmt("p010le")).toBe(10);
    expect(bitDepthFromPixFmt("rgba64le")).toBe(16);
    expect(bitDepthFromPixFmt("gray10le")).toBe(10);
    expect(bitDepthFromPixFmt("nv12")).toBe(8);
  });
  it("detects alpha", () => {
    expect(pixFmtHasAlpha("yuva444p10le")).toBe(true);
    expect(pixFmtHasAlpha("rgba")).toBe(true);
    expect(pixFmtHasAlpha("yuv420p")).toBe(false);
  });
  it("normalises rotation to clockwise degrees", () => {
    expect(rotationFromStream({ side_data_list: [{ side_data_type: "Display Matrix", rotation: -90 }] })).toBe(90);
    expect(rotationFromStream({ side_data_list: [{ rotation: 90 }] })).toBe(270);
    expect(rotationFromStream({ tags: { rotate: "180" } })).toBe(180);
    expect(rotationFromStream({})).toBe(0);
  });
});

describe("parseProbe", () => {
  it("handles a VFR phone clip with rotation and audio", () => {
    const r = parseProbe({
      format: { format_name: "mov,mp4,m4a,3gp,3g2,mj2", duration: "12.345", start_time: "0.000000", bit_rate: "20000000" },
      streams: [
        { codec_type: "video", codec_name: "hevc", width: 1920, height: 1080, r_frame_rate: "120/1", avg_frame_rate: "6789/113",
          pix_fmt: "yuv420p10le", color_transfer: "arib-std-b67", color_space: "bt2020nc", nb_frames: "740", duration: "12.3",
          side_data_list: [{ side_data_type: "Display Matrix", rotation: -90 }] },
        { codec_type: "audio", codec_name: "aac", sample_rate: "48000", channels: 2, channel_layout: "stereo", start_time: "0.02" },
      ],
    }, { path: "C:\\clips\\IMG_0001.MOV" });
    expect(r.kind).toBe("video");
    expect(r.video?.codec).toBe("hevc");
    expect(r.video?.bitDepth).toBe(10);
    expect(r.video?.variableFrameRate).toBe(true);
    expect(r.video?.fps).toEqual({ num: 60, den: 1 });
    expect(r.video?.rotation).toBe(90);
    expect(r.video?.colorTransfer).toBe("arib-std-b67");
    expect(r.audio?.sampleRate).toBe(48000);
    expect(r.durationSec).toBeCloseTo(12.3);
  });

  it("treats a cover-art audio file as audio", () => {
    const r = parseProbe({
      format: { format_name: "mp3", duration: "180.5" },
      streams: [
        { codec_type: "audio", codec_name: "mp3", sample_rate: "44100", channels: 2, duration: "180.5" },
        { codec_type: "video", codec_name: "mjpeg", width: 500, height: 500, disposition: { attached_pic: 1 } },
      ],
    }, { path: "/music/song.mp3" });
    expect(r.kind).toBe("audio");
    expect(r.video).toBeUndefined();
    expect(r.durationSec).toBeCloseTo(180.5);
  });

  it("classifies stills and animated gifs", () => {
    const png = parseProbe({ format: { format_name: "png_pipe" }, streams: [{ codec_type: "video", codec_name: "png", width: 10, height: 10, pix_fmt: "rgba", r_frame_rate: "25/1", avg_frame_rate: "0/0" }] }, { path: "/a.png" });
    expect(png.kind).toBe("image");
    expect(png.durationSec).toBe(0);
    expect(png.video?.hasAlpha).toBe(true);
    const gif = parseProbe({ format: { format_name: "gif", duration: "2.0" }, streams: [{ codec_type: "video", codec_name: "gif", width: 10, height: 10, pix_fmt: "bgra", r_frame_rate: "10/1", avg_frame_rate: "10/1", nb_frames: "20" }] }, { path: "/a.gif" });
    expect(gif.kind).toBe("video");
  });

  it("computes frame count when nb_frames is missing (MKV)", () => {
    const r = parseProbe({
      format: { format_name: "matroska,webm", duration: "10.0" },
      streams: [{ codec_type: "video", codec_name: "vp9", width: 3840, height: 2160, r_frame_rate: "120/1", avg_frame_rate: "120/1", pix_fmt: "yuv420p" }],
    }, { path: "/a.mkv" });
    expect(r.video?.frameCount).toBe(1200);
    expect(r.video?.fps).toEqual({ num: 120, den: 1 });
    expect(r.video?.variableFrameRate).toBe(false);
  });

  it("rejects files without streams", () => {
    expect(() => parseProbe({ format: {}, streams: [] }, { path: "/x.bin" })).toThrow();
  });
});

describe.skipIf(!HAS_FFMPEG)("probeFile (real ffprobe)", () => {
  it("probes H.264 + AAC", async () => {
    const r = await probeFile(FFPROBE!, fixtures.h264WithAudio());
    expect(r.kind).toBe("video");
    expect(r.video?.codec).toBe("h264");
    expect(r.video?.width).toBe(320);
    expect(r.video?.fps).toEqual({ num: 30, den: 1 });
    expect(r.audio?.codec).toBe("aac");
    expect(r.durationSec).toBeGreaterThan(1.9);
  });
  it("probes 10-bit HEVC with HDR tags at 59.94", async () => {
    const r = await probeFile(FFPROBE!, fixtures.hevc10());
    expect(r.video?.codec).toBe("hevc");
    expect(r.video?.bitDepth).toBe(10);
    expect(r.video?.colorTransfer).toBe("smpte2084");
    expect(r.video?.fps).toEqual({ num: 60000, den: 1001 });
  });
  it("probes a PNG still and a WAV", async () => {
    const png = await probeFile(FFPROBE!, fixtures.png());
    expect(png.kind).toBe("image");
    expect(png.video?.width).toBe(64);
    const wav = await probeFile(FFPROBE!, fixtures.wav());
    expect(wav.kind).toBe("audio");
    expect(wav.audio?.channels).toBe(2);
  });
  it("reads display rotation", async () => {
    const r = await probeFile(FFPROBE!, fixtures.rotated());
    expect([90, 270]).toContain(r.video?.rotation);
  });
});
