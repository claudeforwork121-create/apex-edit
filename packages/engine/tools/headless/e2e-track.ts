// Motion tracking end to end: exact source frames from the engine (H.264 decode,
// rotation, scaling) fed to the desktop app's point tracker.
// Media (in www/media): test.mp4 from HANDOFF.md, and track.mp4:
//   ffmpeg -f lavfi -i "mandelbrot=s=1280x720:end_pts=1,trim=end_frame=1" -frames:v 1 bg.png
//   ffmpeg -f lavfi -i "testsrc2=s=96x96" -frames:v 1 obj.png
//   ffmpeg -loop 1 -framerate 30 -i bg.png -loop 1 -framerate 30 -i obj.png -filter_complex \
//     "[0][1]overlay=x='200+6*n':y='150+3*n':format=rgb,format=yuv420p" -t 2 -c:v libx264 -crf 12 -g 30 -bf 2 track.mp4
import createEngine from "../../src/index";
import type { MediaAsset, Project } from "@apex/contract";
import { grayFromRgba, PointTracker, type Gray } from "../../../../apps/desktop/src/renderer/model/tracker";

const F = 705_600_000, FD = F / 30;
const results: Record<string, unknown> = {};
const fail: string[] = [];
const P = (s: string) => { (window as any).__progress = [...((window as any).__progress ?? []), s]; };
const check = (name: string, ok: boolean, info?: unknown) => { P(name); results[name] = ok ? "ok" : { FAIL: info }; if (!ok) fail.push(name); };

(window as any).apex = { mediaUrl: (p: string) => `/media/${encodeURIComponent(p.split("/").pop()!)}` };
const sizes: Record<string, number> = {};
(window as any).apexEngine = {
  invoke: async (ch: string, ...a: any[]) => {
    switch (ch) {
      case "apex-engine:hello": return { version: "t", platform: "linux", ffmpeg: { available: true, path: "x" }, ffprobe: { available: true, path: "x" } };
      case "apex-engine:subscribe": return undefined;
      case "apex-engine:stat": return { exists: true, isFile: true, sizeBytes: sizes[a[0]] ?? 0, mtimeMs: 1 };
      case "apex-engine:find-proxy": return null;
      case "apex-engine:encoders": return [];
      case "apex-engine:fonts": return ["Arial"];
      default: throw new Error(`no ${ch}`);
    }
  },
  send() {}, onEvent: () => () => undefined,
};

const vid = (id: string, name: string, w: number, h: number, dur: number, rotation?: number): MediaAsset => ({
  id, kind: "video", name, path: `/m/${name}`, sizeBytes: sizes[`/m/${name}`]!, duration: dur, importedAt: "",
  video: { codec: "h264", width: w, height: h, fps: { num: 30, den: 1 }, pixelFormat: "yuv420p", bitDepth: 8, ...(rotation ? { rotation } : {}) },
});

function gray(bmp: ImageBitmap): Gray {
  const c = new OffscreenCanvas(bmp.width, bmp.height), g = c.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(bmp, 0, 0);
  return grayFromRgba(g.getImageData(0, 0, bmp.width, bmp.height).data, bmp.width, bmp.height);
}

(async () => {
  if (location.search.includes("gl")) Object.defineProperty(navigator, "gpu", { value: undefined });
  try {
    for (const n of ["test.mp4", "track.mp4"]) sizes[`/m/${n}`] = Number((await fetch(`/media/${n}`, { method: "HEAD" })).headers.get("content-length"));
    const engine = createEngine();
    await engine.init({ programCanvas: document.getElementById("c") as HTMLCanvasElement });
    const media = [vid("t", "test.mp4", 1280, 720, 4 * F), vid("k", "track.mp4", 1280, 720, 2 * F), vid("r", "track.mp4", 1280, 720, 2 * F, 90)];
    const project: Project = {
      formatVersion: 1, id: "p", name: "p", createdAt: "", modifiedAt: "", media, bins: [], scenes: [], activeSequenceId: "s",
      sequences: [{ id: "s", name: "s", settings: { width: 1280, height: 720, fps: { num: 30, den: 1 }, sampleRate: 48000, audioChannels: 2, colorSpace: "rec709", background: [0, 0, 0, 1] },
        videoTracks: [], audioTracks: [], markers: [] }],
    };
    engine.setProject(project);

    // 1. Frames are exact: frame N of test.mp4 has luma N*2+8 (limited range, so RGB grey is (Y-16)*255/219).
    // Out of order on purpose (seeks back and forth).
    const lumas: number[] = [];
    for (const n of [37, 5, 6, 90, 36]) {
      const g = gray(await engine.getSourceFrame("t", n * FD + FD / 3, { maxHeight: 90 }));
      lumas.push(Math.round(g.d[(g.h >> 1) * g.w + (g.w >> 1)]!));
    }
    check("exact frames", lumas.every((l, i) => Math.abs(l - ((([37, 5, 6, 90, 36][i]! * 2 + 8) - 16) * 255) / 219) <= 1.5), lumas);
    const small = await engine.getSourceFrame("t", 0, { maxHeight: 360 });
    check("scaled to max height", small.width === 640 && small.height === 360, [small.width, small.height]);

    // 2. Track the moving card across 59 frames of real H.264 decode.
    const t0 = performance.now();
    const expect = (n: number): [number, number] => [200 + 6 * n + 47.5, 150 + 3 * n + 47.5];
    const first = gray(await engine.getSourceFrame("k", 0));
    const tr = new PointTracker(first, expect(0), { pattern: [61, 61], search: [101, 101] });
    let maxErr = 0, lostAt = -1, minScore = 1;
    for (let n = 1; n < 60; n++) {
      const r = tr.step(gray(await engine.getSourceFrame("k", n * FD)));
      if (r.lost) { lostAt = n; break; }
      const e = expect(n);
      maxErr = Math.max(maxErr, Math.hypot(r.x - e[0], r.y - e[1]));
      minScore = Math.min(minScore, r.score);
    }
    const ms = performance.now() - t0;
    check("tracks real footage", lostAt < 0 && maxErr < 0.35, { lostAt, maxErr, minScore });
    results.trackMsPerFrame = +(ms / 60).toFixed(1);
    results.trackMaxErrPx = +maxErr.toFixed(3);

    // 3. Rotation metadata: 90° clockwise turns the 1280x720 picture into 720x1280,
    // and a source point (x, y) shows at (719 - y, x).
    const rot = await engine.getSourceFrame("r", 0);
    check("rotated frame size", rot.width === 720 && rot.height === 1280, [rot.width, rot.height]);
    const rg = gray(rot);
    const rp = (n: number): [number, number] => { const e = expect(n); return [719 - e[1], e[0]]; };
    const rt = new PointTracker(rg, rp(0), { pattern: [61, 61], search: [101, 101] });
    let rErr = 0, rLost = false;
    for (let n = 1; n < 10; n++) {
      const r = rt.step(gray(await engine.getSourceFrame("r", n * FD)));
      if (r.lost) { rLost = true; break; }
      const e = rp(n);
      rErr = Math.max(rErr, Math.hypot(r.x - e[0], r.y - e[1]));
    }
    check("tracks rotated footage", !rLost && rErr < 0.35, { rLost, rErr });
    engine.dispose();
  } catch (e) {
    fail.push("exception"); results.error = String((e as Error)?.stack ?? e);
  }
  (window as any).__result = { ok: fail.length === 0, fail, results };
})();
