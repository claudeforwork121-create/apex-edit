// Motion blur check: a white box on black sweeps sideways at a known speed and is
// rendered through the engine's export path (renderFrame) with the shutter off, at
// 180° and at 360°. Measures the smear length against shutter × speed, and how
// "steppy" the smear is (visible copies from too few shutter sub-frames).
// No media needed: the box is a generated OBJ.
import * as THREE from "three";
import createEngine from "../../src/index";
import { newCamera } from "../../../../apps/desktop/src/renderer/model/factory";

const F = 705_600_000, FPS = 30, FD = F / FPS;
const out: Record<string, unknown> = {};
const boxObj = (() => {
  const s = 0.1;
  const v = [[-s, -s, -s], [s, -s, -s], [s, s, -s], [-s, s, -s], [-s, -s, s], [s, -s, s], [s, s, s], [-s, s, s]];
  const f = [[1, 2, 3, 4], [5, 8, 7, 6], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 8, 4], [5, 1, 4, 8]];
  return v.map((p) => `v ${p.join(" ")}`).join("\n") + "\n" + f.map((q) => `f ${q.join(" ")}`).join("\n") + "\n";
})();
const boxUrl = URL.createObjectURL(new Blob([boxObj], { type: "text/plain" }));
(window as any).apex = { mediaUrl: (p: string) => (p.endsWith("box.obj") ? boxUrl : `/media/${encodeURIComponent(p.split("/").pop()!)}`) };
(window as any).apexEngine = {
  invoke: async (ch: string) => {
    switch (ch) {
      case "apex-engine:hello": return { version: "t", platform: "linux", ffmpeg: { available: true, path: "x" }, ffprobe: { available: true, path: "x" } };
      case "apex-engine:subscribe": return undefined;
      case "apex-engine:find-textures": return [];
      case "apex-engine:encoders": return [];
      case "apex-engine:fonts": return ["Arial"];
      case "apex-engine:find-proxy": return null;
      default: throw new Error(`no ${ch}`);
    }
  },
  send() {}, onEvent: () => () => undefined,
};
const P = (s: string) => { (window as any).__progress = s; };
if (location.search.includes("gl")) Object.defineProperty(navigator, "gpu", { value: undefined });
const z = (v: unknown) => ({ value: v });
const tr = (p = [0, 0, 0], r = [0, 0, 0], s = [1, 1, 1]) => ({ position: z(p), rotation: z(r), scale: z(s) });

(async () => {
  try {
    const W = 960, H = 540;
    // Box sweeps x = -12 → +12 m over 2 s: 12 m/s. Camera 6 m away, 50 mm (full-frame) lens.
    const box: any = {
      id: "box", name: "Box", kind: "model", mediaId: "boxm", visible: z(true), locked: false, castShadow: false, receiveShadow: false, poses: {},
      transform: { position: { value: [-3, 0, 0], keyframes: [{ id: "a", t: 0, v: [-12, 0, 0], interp: "linear" }, { id: "b", t: 2 * F, v: [12, 0, 0], interp: "linear" }] }, rotation: z([0, 0, 0]), scale: z([1, 1, 1]) },
      materials: [{ target: "*", baseColor: z([0, 0, 0, 1]), metalness: z(0), roughness: z(1), emissive: z([1, 1, 1, 1]), emissiveIntensity: z(1) }],
    };
    const cam = (id: string, mb: boolean, angle: number) => ({ ...newCamera(id, [0, 0, 6], [0, 0, 0], 50), id, motionBlur: { enabled: mb, shutterAngle: angle } });
    const cams = [cam("off", false, 180), cam("s180", true, 180), cam("s360", true, 360)];
    const scene: any = {
      id: "sc", name: "Blur", objects: [box, ...cams], duration: 2 * F, unitScale: 1, activeCameraId: "off",
      environment: { background: { type: "color", color: [0, 0, 0, 1] }, ambient: z([0, 0, 0, 0]), groundPlane: { enabled: false, shadowOnly: true, height: -5 } },
      render: { toneMapping: "none", exposure: z(0), shadows: "off", ambientOcclusion: false, bloom: { enabled: false, strength: 0, threshold: 1 }, antialias: "fxaa" },
    };
    const asset: any = { id: "boxm", kind: "model3d", name: "box.obj", path: "/x/box.obj", sizeBytes: 1, duration: 0, importedAt: "", model: { format: "obj", triangleCount: 12, meshCount: 1, animations: [], parts: [] } };
    const S = { width: W, height: H, fps: { num: FPS, den: 1 }, sampleRate: 48000, audioChannels: 2, colorSpace: "rec709", background: [0, 0, 0, 1] };
    const ctf = { position: z([0, 0]), scale: z([1, 1]), rotation: z(0), anchor: z([0, 0]), crop: { left: z(0), right: z(0), top: z(0), bottom: z(0) }, opacity: z(1), blendMode: "normal" };
    const clips = cams.map((c, i) => ({ id: `c${i}`, type: "scene3d", name: c.id, start: i * 2 * F, duration: 2 * F, enabled: true, effects: [], sceneId: "sc", sceneIn: 0, cameraId: c.id, transform: ctf }));
    const project: any = { formatVersion: 1, id: "p", name: "mb", createdAt: "", modifiedAt: "", bins: [], scenes: [scene], activeSequenceId: "s", media: [asset],
      sequences: [{ id: "s", name: "s", settings: S, markers: [], audioTracks: [], videoTracks: [{ id: "v1", kind: "video", name: "V1", muted: false, solo: false, locked: false, clips }] }] };
    P("engine");
    const engine: any = createEngine();
    await engine.init({ programCanvas: document.getElementById("c") });
    out.backend = engine.getCapabilities().renderBackend;
    engine.setProject(project);

    // Expected speed in pixels per frame at the centre: 12 m/s at 6 m, 50 mm on a 24 mm-tall sensor.
    const pxPerM = (H / 2) / (6 * (12 / 50));
    const speedPx = (12 * pxPerM) / FPS;
    out.speedPxPerFrame = Math.round(speedPx * 10) / 10;
    const boxPx = 0.2 * pxPerM;

    const c = new OffscreenCanvas(W, H), cx = c.getContext("2d", { willReadFrequently: true })!;
    const tMid = Math.round(F / FD) * FD; // x = 0 at t = 1 s
    const profiles: Record<string, number[]> = {};
    for (const [i, cl] of clips.entries()) {
      P(`render ${cl.name}`);
      const bmp: ImageBitmap = await engine.renderFrame(i * 2 * F + tMid);
      cx.drawImage(bmp, 0, 0, W, H); bmp.close();
      await fetch(`/upload/mb-${cl.name}.png`, { method: "POST", body: await c.convertToBlob({ type: "image/png" }) });
      // Average 9 rows through the centre (luma 0..1).
      const img = cx.getImageData(0, H / 2 - 4, W, 9);
      const prof = new Array<number>(W).fill(0);
      for (let y = 0; y < 9; y++) for (let x = 0; x < W; x++) { const k = (y * W + x) * 4; prof[x]! += (0.2126 * img.data[k]! + 0.7152 * img.data[k + 1]! + 0.0722 * img.data[k + 2]!) / 255 / 9; }
      profiles[cl.name] = prof;
    }
    const measure = (p: number[]) => {
      const peak = Math.max(...p);
      const above = (th: number) => { let a = -1, b = -1; p.forEach((v, x) => { if (v > th * peak) { if (a < 0) a = x; b = x; } }); return b - a + 1; };
      const energy = p.reduce((s, v) => s + v, 0);
      // Steppiness: largest jump between neighbouring pixels inside the smear, relative to peak.
      let maxJump = 0;
      const a = p.findIndex((v) => v > 0.02 * peak), b = p.length - 1 - [...p].reverse().findIndex((v) => v > 0.02 * peak);
      // Count local maxima (copies) along the smear after a tiny smoothing.
      let peaks = 0;
      for (let x = a + 2; x <= b - 2; x++) {
        maxJump = Math.max(maxJump, Math.abs(p[x]! - p[x - 1]!) / peak);
        const s = (k: number) => (p[k - 1]! + p[k]! + p[k + 1]!) / 3;
        if (s(x) > s(x - 1) && s(x) >= s(x + 1) && s(x) - Math.min(s(x - 2), s(x + 2)) > 0.04 * peak) peaks++;
      }
      return { peak: Math.round(peak * 1000) / 1000, width50: above(0.5), width5: above(0.05), energy: Math.round(energy * 10) / 10, maxJump: Math.round(maxJump * 1000) / 1000, copies: peaks };
    };
    const m = Object.fromEntries(Object.entries(profiles).map(([k, p]) => [k, measure(p)]));
    out.measure = m;
    out.boxPx = Math.round(boxPx * 10) / 10;
    // Expected smear (extra width at the 5% level) = shutter fraction × speed.
    const extra = (k: string) => m[k]!.width5 - m.off!.width5;
    out.extraPx = { s180: extra("s180"), s360: extra("s360"), expect180: Math.round(speedPx * 0.5), expect360: Math.round(speedPx) };
    const fails: string[] = [];
    if (Math.abs(extra("s180") - speedPx * 0.5) > Math.max(4, 0.25 * speedPx * 0.5)) fails.push("180° smear length off");
    if (Math.abs(extra("s360") - speedPx) > Math.max(4, 0.25 * speedPx)) fails.push("360° smear length off");
    // Brightness is conserved by averaging (total energy roughly the same).
    for (const k of ["s180", "s360"]) if (Math.abs(m[k]!.energy / m.off!.energy - 1) > 0.12) fails.push(`${k} energy not conserved`);
    // A smooth smear has one peak (or a flat top) and no big jumps; too few sub-frames show as steps and copies.
    for (const k of ["s180", "s360"]) {
      if (m[k]!.copies > 1) fails.push(`${k} shows ${m[k]!.copies} separate copies`);
      if (m[k]!.maxJump > 0.06) fails.push(`${k} smear is stepped (jump ${m[k]!.maxJump} of peak)`);
    }
    out.fails = fails;
    (window as any).__result = { ok: fails.length === 0, ...out };
  } catch (e) {
    (window as any).__result = { ok: false, error: String((e as Error)?.stack ?? e), ...out };
  }
})();
void THREE;
