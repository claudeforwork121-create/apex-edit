import { describe, expect, it } from "vitest";
import type { MediaAsset, MotionTrackSample, Vec2 } from "@apex/contract";
import { evaluate, frameDuration } from "@apex/contract";
import { PointTracker, type Gray } from "../src/renderer/model/tracker";
import { applyTrack, layerBox, layerMap, mergeSamples, newMotionTrack, smoothSamples, trackPositionAt, trackTargets } from "../src/renderer/model/tracking";
import { clipsForAsset, newProject, newTextClip } from "../src/renderer/model/factory";

/* ----------------------- synthetic footage ----------------------- */

/** Deterministic smooth texture: a sum of sinusoids at irrational-ish frequencies. */
function texture(seed: number) {
  const waves = Array.from({ length: 9 }, (_, i) => {
    const a = Math.sin(seed * 12.9898 + i * 78.233) * 43758.5453;
    const r = a - Math.floor(a);
    const ang = r * Math.PI * 2, f = 0.05 + 0.12 * ((r * 7.31) % 1);
    return { kx: Math.cos(ang) * f, ky: Math.sin(ang) * f, ph: r * 17 };
  });
  return (x: number, y: number) => waves.reduce((s, w) => s + Math.sin(w.kx * x + w.ky * y + w.ph), 0);
}

const bg = texture(1), obj = texture(7);
const RADIUS = 22;

/** A textured disc at (ox, oy) moving over a static textured background. */
function frame(w: number, h: number, ox: number, oy: number, gain = 1, offset = 0): Gray {
  const d = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const dx = x - ox, dy = y - oy;
    const v = dx * dx + dy * dy < RADIUS * RADIUS ? 128 + 14 * obj(dx, dy) : 100 + 10 * bg(x, y);
    d[y * w + x] = v * gain + offset;
  }
  return { w, h, d };
}

function trackPath(path: (i: number) => Vec2, n: number, opts: { search: [number, number]; light?: (i: number) => [number, number] }) {
  const W = 320, H = 200;
  const p0 = path(0);
  const tr = new PointTracker(frame(W, H, p0[0], p0[1]), p0, { pattern: [25, 25], search: opts.search });
  let maxErr = 0, lost = false;
  for (let i = 1; i < n; i++) {
    const p = path(i), [g, o] = opts.light?.(i) ?? [1, 0];
    const r = tr.step(frame(W, H, p[0], p[1], g, o));
    if (r.lost) { lost = true; break; }
    maxErr = Math.max(maxErr, Math.hypot(r.x - p[0], r.y - p[1]));
  }
  return { maxErr, lost };
}

describe("point tracker", () => {
  it("follows slow sub-pixel motion to within 0.05 px", () => {
    const r = trackPath((i) => [80 + i * 1.37, 70 - i * 0.83], 50, { search: [41, 41] });
    expect(r.lost).toBe(false);
    expect(r.maxErr).toBeLessThan(0.05);
  });

  it("follows fast motion (9 px per frame) through the coarse-to-fine search", () => {
    const r = trackPath((i) => [50 + i * 9, 100 + Math.sin(i / 3) * 12], 24, { search: [71, 71] });
    expect(r.lost).toBe(false);
    expect(r.maxErr).toBeLessThan(0.05);
  });

  it("keeps the lock through a lighting change", () => {
    const r = trackPath((i) => [100 + i, 90 + i * 0.5], 40, { search: [41, 41], light: (i) => [1 - i * 0.008, i * 1.2] });
    expect(r.lost).toBe(false);
    expect(r.maxErr).toBeLessThan(0.05);
  });

  it("reports the point lost when it disappears", () => {
    const W = 320, H = 200;
    const tr = new PointTracker(frame(W, H, 150, 100), [150, 100], { pattern: [25, 25], search: [41, 41] });
    expect(tr.step(frame(W, H, 151, 100)).lost).toBe(false);
    const empty: Gray = { w: W, h: H, d: new Float32Array(W * H).fill(90) };
    expect(tr.step(empty).lost).toBe(true);
  });

  it("flags a pattern with no detail", () => {
    const flat: Gray = { w: 100, h: 100, d: new Float32Array(100 * 100).fill(50) };
    expect(new PointTracker(flat, [50, 50], { pattern: [15, 15], search: [31, 31] }).featureless).toBe(true);
  });
});

/* ----------------------- project side ----------------------- */

const F = 705_600_000;
const video: MediaAsset = {
  id: "m1", kind: "video", name: "a.mp4", path: "/a.mp4", sizeBytes: 1, duration: 4 * F, importedAt: "",
  video: { codec: "h264", width: 1920, height: 1080, fps: { num: 30, den: 1 }, pixelFormat: "yuv420p", bitDepth: 8 },
};

function setup() {
  const p = newProject();
  p.media.push(video);
  const seq = p.sequences[0]!;
  seq.settings.width = 1920; seq.settings.height = 1080; seq.settings.fps = { num: 30, den: 1 };
  const { video: v } = clipsForAsset(video, 0);
  const clip = v!;
  clip.duration = 2 * F;
  seq.videoTracks[0]!.clips = [clip];
  const title = newTextClip(0, "Label"); title.duration = 2 * F;
  seq.videoTracks[1]!.clips = [title];
  const fd = frameDuration(seq.settings.fps);
  const track = newMotionTrack("Track 1", { t: 0, p: [0.5, 0.5] }, 16 / 9);
  // The feature moves right 0.01 of the width and down 0.005 of the height per frame.
  const samples: MotionTrackSample[] = Array.from({ length: 30 }, (_, i) => ({ t: i * fd, p: [0.5 + i * 0.01, 0.5 + i * 0.005] as Vec2, score: 0.95 }));
  mergeSamples(track, samples, fd / 2);
  clip.motionTracks = [track];
  return { p, seq, clip, title, track, fd };
}

describe("motion track data", () => {
  it("merges samples by frame and interpolates between them", () => {
    const { track, fd } = setup();
    expect(track.samples.length).toBe(30);
    mergeSamples(track, [{ t: 3 * fd + 10, p: [0, 0], score: 1 }], fd / 2);
    expect(track.samples.length).toBe(30);
    const mid = trackPositionAt(track, 4.5 * fd)!;
    expect(mid[0]).toBeCloseTo(0.545, 6);
    expect(trackPositionAt(track, 40 * fd)).toBeNull();
  });

  it("smoothing keeps a straight path straight and evens out jitter", () => {
    const line = Array.from({ length: 20 }, (_, i) => ({ t: i, p: [i * 0.01, 0.2] as Vec2, score: 1 }));
    const sm = smoothSamples(line, 3);
    expect(sm[10]!.p[0]).toBeCloseTo(0.1, 6);
    const jitter = line.map((s, i) => ({ ...s, p: [s.p[0], 0.2 + (i % 2 ? 0.01 : -0.01)] as Vec2 }));
    const sj = smoothSamples(jitter, 3);
    expect(Math.abs(sj[10]!.p[1] - 0.2)).toBeLessThan(0.002);
  });

  it("maps layer uv to sequence pixels and back through the clip transform", () => {
    const { p, seq, clip } = setup();
    clip.transform!.position.value = [100, -40];
    clip.transform!.scale.value = [0.5, 0.5];
    clip.transform!.rotation.value = 30;
    const box = layerBox(clip, p, 1920, 1080);
    const m = layerMap(clip, box, 0, seq.settings.width, seq.settings.height);
    const back = m.toUv(m.toSeq([0.3, 0.8]));
    expect(back[0]).toBeCloseTo(0.3, 9);
    expect(back[1]).toBeCloseTo(0.8, 9);
    expect(m.toSeq([0.5, 0.5])).toEqual([1060, 500]);
  });
});

describe("applying a track", () => {
  it("lists targets: stabilise, other clips' positions and masks", () => {
    const { seq, clip } = setup();
    clip.effects.push({ id: "mk", type: "utility.mask", enabled: true, params: { shape: { value: "ellipse" }, center: { value: [0.5, 0.5] } } });
    const labels = trackTargets(seq, clip.id).map((t) => t.target.kind);
    expect(labels).toEqual(["stabilize", "mask", "position"]);
  });

  it("moves another clip with the point, keeping its place at the reference frame", () => {
    const { p, seq, clip, title, track, fd } = setup();
    title.transform.position.value = [-200, 50];
    const n = applyTrack(p, seq, clip.id, track.id, { kind: "position", clipId: title.id }, { refT: 10 * fd, smooth: 0, tolerance: fd / 2 });
    expect(n).toBe(30);
    // At the reference frame the title stays put.
    expect(evaluate(title.transform.position, 10 * fd)).toEqual([-200, 50]);
    // 10 frames later the point moved 0.1 of 1920 px right and 0.05 of 1080 px down.
    const v = evaluate(title.transform.position, 20 * fd);
    expect(v[0]).toBeCloseTo(-200 + 192, 6);
    expect(v[1]).toBeCloseTo(50 + 54, 6);
  });

  it("stabilises by moving the clip against the motion", () => {
    const { p, seq, clip, track, fd } = setup();
    expect(applyTrack(p, seq, clip.id, track.id, { kind: "stabilize" }, { refT: 0, smooth: 0, tolerance: fd / 2 })).toBe(30);
    const v = evaluate(clip.transform!.position, 5 * fd);
    expect(v[0]).toBeCloseTo(-96, 6);
    expect(v[1]).toBeCloseTo(-27, 6);
  });

  it("moves a mask centre on the same clip in layer space, and offsets pen paths", () => {
    const { p, seq, clip, track, fd } = setup();
    clip.effects.push({ id: "e", type: "utility.mask", enabled: true, params: { shape: { value: "ellipse" }, center: { value: [0.4, 0.4] } } });
    clip.effects.push({ id: "q", type: "utility.mask", enabled: true, params: { shape: { value: "path" }, path: { value: "0.1,0.1;0.2,0.1;0.2,0.2" } } });
    applyTrack(p, seq, clip.id, track.id, { kind: "mask", clipId: clip.id, effectId: "e" }, { refT: 0, smooth: 0, tolerance: fd / 2 });
    const c = evaluate(clip.effects[0]!.params.center!, 10 * fd) as Vec2;
    expect(c[0]).toBeCloseTo(0.5, 9);
    expect(c[1]).toBeCloseTo(0.45, 9);
    applyTrack(p, seq, clip.id, track.id, { kind: "mask", clipId: clip.id, effectId: "q" }, { refT: 0, smooth: 0, tolerance: fd / 2 });
    expect(String(evaluate(clip.effects[1]!.params.path!, 10 * fd))).toBe("0.2,0.15;0.3,0.15;0.3,0.25");
  });

  it("refuses targets that don't overlap the track", () => {
    const { p, seq, clip, title, track, fd } = setup();
    title.start = 3 * F;
    expect(typeof applyTrack(p, seq, clip.id, track.id, { kind: "position", clipId: title.id }, { refT: 0, smooth: 0, tolerance: fd / 2 })).toBe("string");
  });
});
