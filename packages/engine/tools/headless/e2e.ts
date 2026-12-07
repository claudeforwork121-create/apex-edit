import createEngine from "../../src/index";
import type { Project, MediaAsset } from "@apex/contract";

const F = 705_600_000, FD = F / 30;
const results: Record<string, unknown> = {};
const fail: string[] = [];
const P = (s: string) => { (window as any).__progress = [...((window as any).__progress ?? []), s]; };
const check = (name: string, ok: boolean, info?: unknown) => { P(name); results[name] = ok ? "ok" : { FAIL: info }; if (!ok) fail.push(name); };

(window as any).apex = { mediaUrl: (p: string) => `/media/${encodeURIComponent(p.split("/").pop()!)}` };
const sizes: Record<string, number> = { "/m/test.mp4": 46921, "/m/test.f32": 1540096 };
(window as any).apexEngine = {
  invoke: async (ch: string, ...a: any[]) => {
    switch (ch) {
      case "apex-engine:hello": return { version: "t", platform: "linux", ffmpeg: { available: true, path: "x" }, ffprobe: { available: true, path: "x" } };
      case "apex-engine:subscribe": return undefined;
      case "apex-engine:stat": return { exists: true, isFile: true, sizeBytes: sizes[a[0]] ?? 0, mtimeMs: 1 };
      case "apex-engine:conform-audio": return { pcmPath: "/m/test.f32", peaksPath: "/m/none.peaks", sampleRate: 48000, channels: 2, frames: 1540096 / 8, peaksPerSecond: 1000 };
      case "apex-engine:find-proxy": return null;
      case "apex-engine:encoders": return [];
      case "apex-engine:fonts": return ["Arial"];
      case "apex-engine:write-temp": await fetch(`/upload/${a[0]}`, { method: "POST", body: a[1] }); return "/tmp/" + a[0];
      case "apex-engine:append-temp": await fetch(`/upload/${a[0].split("/").pop()}`, { method: "POST", body: a[1] }); return 0;
      case "apex-engine:export-start": (window as any).__spec = a[0]; return "S1";
      case "apex-engine:export-drain": await Promise.all((window as any).__posts ?? []); return 0;
      case "apex-engine:export-finish": await Promise.all((window as any).__posts ?? []); return { outputPath: "/out.mp4", sizeBytes: 1, durationSec: 1 };
      case "apex-engine:export-cancel": return undefined;
      default: throw new Error(`no ${ch}`);
    }
  },
  send: (_ch: string, _id: string, data: Uint8Array) => { ((window as any).__posts ??= []).push(fetch("/upload/frames.raw", { method: "POST", body: data })); },
  onEvent: () => () => undefined,
};

const asset: MediaAsset = { id: "m1", kind: "video", name: "test.mp4", path: "/m/test.mp4", sizeBytes: 46921, duration: 4 * F, importedAt: "",
  video: { codec: "h264", width: 1280, height: 720, fps: { num: 30, den: 1 }, pixelFormat: "yuv420p", bitDepth: 8 },
  audio: { codec: "aac", sampleRate: 48000, channels: 2 } };
const z = (v: any) => ({ value: v });
const tf = { position: z([0, 0]), scale: z([1, 1]), rotation: z(0), anchor: z([0, 0]), crop: { left: z(0), right: z(0), top: z(0), bottom: z(0) }, opacity: z(1), blendMode: "normal" as const };
const project: Project = {
  formatVersion: 1, id: "p", name: "p", createdAt: "", modifiedAt: "", media: [asset], bins: [], scenes: [], activeSequenceId: "s",
  sequences: [{ id: "s", name: "s", settings: { width: 1280, height: 720, fps: { num: 30, den: 1 }, sampleRate: 48000, audioChannels: 2, colorSpace: "rec709", background: [0, 0, 0, 1] },
    videoTracks: [{ id: "v1", kind: "video", name: "V1", muted: false, solo: false, locked: false, clips: [
      { id: "c1", type: "media", name: "a", start: 0, duration: 4 * F, enabled: true, effects: [], mediaId: "m1", sourceIn: 0, speed: 1, timeInterpolation: "nearest", stream: "video", transform: tf }] }],
    audioTracks: [{ id: "a1", kind: "audio", name: "A1", muted: false, solo: false, locked: false, clips: [
      { id: "c2", type: "media", name: "a", start: 0, duration: 4 * F, enabled: true, effects: [], mediaId: "m1", sourceIn: 0, speed: 1, timeInterpolation: "nearest", stream: "audio", audio: { gainDb: z(0), pan: z(0), muted: false } }] }],
    markers: [] }],
};

async function lumaAt(engine: any, t: number): Promise<number> {
  const bmp: ImageBitmap = await engine.renderFrame(t, { width: 64, height: 36 });
  const c = new OffscreenCanvas(64, 36); const g = c.getContext("2d")!; g.drawImage(bmp, 0, 0);
  return g.getImageData(32, 18, 1, 1).data[0]!;
}

(async () => {
  // Real sizes of the local test files (they differ between FFmpeg builds).
  for (const n of ["test.mp4", "test.f32"]) sizes[`/m/${n}`] = Number((await fetch(`/media/${n}`, { method: "HEAD" })).headers.get("content-length")) || sizes[`/m/${n}`]!;
  (asset as { sizeBytes: number }).sizeBytes = sizes["/m/test.mp4"]!;
  // Add ?gl to the page URL to force the WebGL2 backend.
  if (location.search.includes("gl")) Object.defineProperty(navigator, "gpu", { value: undefined });
  try {
    const engine = createEngine();
    const events: Record<string, number> = {};
    let lastTime = 0, meterMax = -200;
    const states: string[] = [];
    for (const ev of ["time", "state", "stats", "meters", "warning", "error"] as const) engine.on(ev, ((...a: any[]) => {
      events[ev] = (events[ev] ?? 0) + 1;
      if (ev === "time") lastTime = a[0];
      if (ev === "state") states.push(a[0]);
      if (ev === "meters") meterMax = Math.max(meterMax, ...a[0]);
      if (ev === "warning" || ev === "error") (results.msgs ??= [] as string[]) && (results.msgs as string[]).push(a[0].message);
    }) as any);
    const canvas = document.getElementById("c") as HTMLCanvasElement;
    P('init'); await engine.init({ programCanvas: canvas }); P('inited');
    engine.resizeProgram(640, 360, 1);
    const caps = engine.getCapabilities();
    results.backend = caps.renderBackend; results.gpu = caps.gpuName; results.hwdec = caps.hardwareDecode.map((h) => h.codec);
    engine.setProject(project);
    engine.setActiveSequence("s");
    // Frame-exact offline renders, out of order.
    // Decoders expand limited-range luma (16..235) to full range.
    const want = (n: number) => Math.max(0, Math.min(255, Math.round(((n * 2 + 8) - 16) * 255 / 219)));
    const got: number[] = [];
    for (const n of [0, 37, 12, 89, 90, 119, 3]) { P('rf'+n); got.push(await lumaAt(engine, n * FD)); }
    const exp = [0, 37, 12, 89, 90, 119, 3].map(want);
    check("renderFrame exact frames", got.every((v, i) => Math.abs(v - exp[i]!) <= 3), { got, exp });
    // Program seek resolves and reports time.
    const t0 = performance.now();
    await engine.seek(50 * FD);
    results.seekMs = Math.round(performance.now() - t0);
    check("seek time event", lastTime === 50 * FD, lastTime);
    const scopes = await engine.getScopes(["waveform", "histogram"]);
    check("scopes", !!scopes.waveform && scopes.waveform.width > 0);
    // Playback with audio clock.
    engine.play();
    await new Promise((r) => setTimeout(r, 1500));
    const tPlay = engine.getTime();
    engine.pause();
    results.playedSec = (tPlay - 50 * FD) / F;
    check("played ~1.5 s", Math.abs((tPlay - 50 * FD) / F - 1.5) < 0.35, (tPlay - 50 * FD) / F);
    check("state events", states.includes("playing") && states[states.length - 1] === "paused", states);
    check("time events during play", (events.time ?? 0) > 15, events.time);
    check("audio meters", meterMax > -20, meterMax);
    // Play to the end stops at the last frame.
    await engine.seek(118 * FD);
    engine.play();
    await new Promise((r) => setTimeout(r, 600));
    check("stops at end", engine.getState() === "paused" && engine.getTime() === 119 * FD, { s: engine.getState(), t: engine.getTime() / FD });
    // Reverse shuttle.
    await engine.seek(100 * FD);
    engine.setRate(-1);
    await new Promise((r) => setTimeout(r, 700));
    const tr = engine.getTime(); engine.pause();
    check("reverse playback", tr < 100 * FD - 8 * FD, tr / FD);
    const sp = structuredClone(project); (sp.sequences[0]!.videoTracks[0]!.clips as any[]).push({ id: "so", type: "solid", name: "s", start: 4 * F, duration: F, enabled: true, effects: [], fill: z([1, 0, 0, 1]), transform: tf });
    engine.setProject(sp);
    { const bmp: ImageBitmap = await engine.renderFrame(4 * F + FD, { width: 64, height: 36 }); const c = new OffscreenCanvas(64, 36); const g = c.getContext("2d")!; g.drawImage(bmp, 0, 0); results.solidPx = [...g.getImageData(32, 18, 1, 1).data]; }
    for (const [name, params] of [
      ["mask ellipse", { shape: z("ellipse"), center: z([0.5, 0.5]), size: z([0.4, 0.4]), feather: z(0) }],
      ["mask path", { shape: z("path"), path: z("0.3,0.3;0.7,0.3;0.7,0.7;0.3,0.7"), smooth: z(false), feather: z(0) }],
      ["mask inverted rect", { shape: z("rectangle"), center: z([0.5, 0.5]), size: z([0.4, 0.4]), feather: z(0), invert: z(true) }],
    ] as const) {
      const mp = structuredClone(sp); const so = (mp.sequences[0]!.videoTracks[0]!.clips as any[]).find((c) => c.id === "so");
      so.effects = [{ id: "mk", type: "utility.mask", enabled: true, params }];
      engine.setProject(mp);
      const bmp: ImageBitmap = await engine.renderFrame(4 * F + FD, { width: 64, height: 36 }); const c = new OffscreenCanvas(64, 36); const g = c.getContext("2d")!; g.drawImage(bmp, 0, 0);
      const mid = g.getImageData(32, 18, 1, 1).data[0]!, corner = g.getImageData(2, 2, 1, 1).data[0]!;
      const inverted = name.includes("inverted");
      check(name, inverted ? mid < 30 && corner > 200 : mid > 200 && corner < 30, { mid, corner, row: Array.from({ length: 16 }, (_, i) => g.getImageData(i * 4, 18, 1, 1).data[0]), col: Array.from({ length: 9 }, (_, i) => g.getImageData(32, i * 4, 1, 1).data[0]) });
    }
    engine.setProject(project);
    { const comp = (engine as any).comp; const px = await comp.readPixels("offline", 8, 8, { transfer: 1, gamut: "rec709", toneMap: false }); results.readPx = [...px.slice(0, 8)]; }
    results.late = [await lumaAt(engine, 37 * FD), await lumaAt(engine, 89 * FD)];
    {
      const z3 = (v: any) => ({ value: v });
      const tr = { position: z3([0, 0, 0]), rotation: z3([0, 0, 0]), scale: z3([1, 1, 1]) };
      const scene: any = { id: "sc", name: "S", objects: [
        { id: "cam", name: "Cam", kind: "camera", transform: { ...tr, position: z3([0, 0, 5]) }, visible: z3(true), locked: false, projection: "perspective", focalLengthMm: z3(35), orthoHeight: z3(10), near: 0.1, far: 100, depthOfField: { enabled: true, focusDistance: z3(5), fStop: z3(2.8) }, motionBlur: { enabled: false, shutterAngle: 180 } },
        { id: "l1", name: "Key", kind: "light", lightType: "directional", transform: { ...tr, position: z3([3, 5, 4]) }, visible: z3(true), locked: false, color: z3([1, 1, 1, 1]), intensity: z3(2), castShadow: true },
        { id: "l2", name: "Fill", kind: "light", lightType: "point", transform: { ...tr, position: z3([-3, 2, 4]) }, visible: z3(true), locked: false, color: z3([1, 1, 1, 1]), intensity: z3(1), castShadow: true },
      ], activeCameraId: "cam", environment: { background: { type: "color", color: [0.2, 0.4, 0.8, 1] }, ambient: z3([1, 1, 1, 1]), groundPlane: { enabled: true, shadowOnly: true, height: 0 } },
        render: { toneMapping: "aces", exposure: z3(0), shadows: "soft", ambientOcclusion: true, bloom: { enabled: true, strength: 0.6, threshold: 0.8 }, antialias: "msaa4" }, duration: 10 * F, unitScale: 1 };
      const p3 = structuredClone(project); p3.scenes = [scene];
      (p3.sequences[0]!.videoTracks[0]!.clips as any[]).push({ id: "s3", type: "scene3d", name: "3d", start: 4 * F, duration: F, enabled: true, effects: [], sceneId: "sc", sceneIn: 0, transform: tf });
      engine.setProject(p3);
      P("scene-render");
      const t0 = performance.now();
      const bmp0: ImageBitmap = await engine.renderFrame(4 * F + FD); results.big = bmp0.width; results.bigMs = Math.round(performance.now() - t0);
      const bmp: ImageBitmap = await engine.renderFrame(4 * F + FD, { width: 64, height: 36 });
      const c = new OffscreenCanvas(64, 36); const g = c.getContext("2d")!; g.drawImage(bmp, 0, 0);
      results.scenePx = [...g.getImageData(32, 18, 1, 1).data]; results.sceneMs = Math.round(performance.now() - t0);
      results.sceneThumb = (await engine.renderSceneThumbnail("sc", 0, 32, 18)).width;
      P("scene-export");
      const t1 = performance.now();
      const h3 = engine.startExport({ sequenceId: "s", outputPath: "/o3.mp4", range: { start: 4 * F, end: 4 * F + 3 * FD }, useProxies: false, temporalSamples: 1,
        video: { encoderId: "libx264", container: "mp4", width: 3840, height: 2160, fps: { num: 30, den: 1 }, rateControl: { mode: "cq", quality: 18 }, tenBit: false, preset: "fast", keyframeIntervalSec: 1, colorSpace: "rec709" } }, (p) => P("ep " + p.phase + " " + p.framesDone + " " + Math.round(performance.now() - t1)));
      await h3.done; results.scene4kMs = Math.round(performance.now() - t1);
      engine.setProject(project);
    }
    const h = engine.startExport({ sequenceId: "s", outputPath: "/out.mp4", range: { start: 36 * FD, end: 40 * FD }, useProxies: false, temporalSamples: 1,
      video: { encoderId: "libx264", container: "mp4", width: 640, height: 360, fps: { num: 30, den: 1 }, rateControl: { mode: "cq", quality: 18 }, tenBit: false, preset: "fast", keyframeIntervalSec: 1, colorSpace: "rec709" },
      audio: { codec: "aac", bitrateKbps: 192, sampleRate: 48000, channels: 2 } }, () => undefined);
    await h.done; results.exportSpec = (window as any).__spec.video;
    results.events = events;
    engine.dispose();
  } catch (e) {
    fail.push("exception"); results.exception = String((e as Error)?.stack ?? e);
  }
  (window as any).__result = { pass: fail.length === 0, fail, ...results };
})();
