// Renders the Halo punch test (wide shot, then a camera locked to the fist) through the real engine.
import createEngine from "../../src/index";
const F = 705_600_000, FPS = 30, FD = F / FPS;
const out: Record<string, unknown> = {};
const TEX = ["Legs_Roughness.png","Chest_Metallic.png","Arms_Base_color.png","Helmet_Base_color.png","Chest_Normal_OpenGL.png","Legs_Metallic.png","Arms_Normal_OpenGL.png","Chest_Roughness.png","Chest_Base_color.png","Helmet_Roughness.png","Arms_Roughness.png","Legs_Base_color.png","Helmet_Metallic.png","Arms_Metallic.png","Legs_Normal_OpenGL.png","Helmet_Normal_OpenGL.png"].map((n) => "/x/textures/" + n);
(window as any).apex = { mediaUrl: (p: string) => `/media/${encodeURIComponent(p.split("/").pop()!)}` };
(window as any).apexEngine = {
  invoke: async (ch: string) => {
    switch (ch) {
      case "apex-engine:hello": return { version: "t", platform: "linux", ffmpeg: { available: true, path: "x" }, ffprobe: { available: true, path: "x" } };
      case "apex-engine:subscribe": return undefined;
      case "apex-engine:find-textures": return TEX;
      case "apex-engine:encoders": return [];
      case "apex-engine:fonts": return ["Arial"];
      case "apex-engine:find-proxy": return null;
      default: throw new Error(`no ${ch}`);
    }
  },
  send() {}, onEvent: () => () => undefined,
};
const P = (s: string) => { (window as any).__progress = s; };
(async () => {
  try {
    const d = await (await fetch("/media/punch.json")).json();
    const z = (v: unknown) => ({ value: v });
    const tr = (p = [0, 0, 0], r = [0, 0, 0]) => ({ position: z(p), rotation: z(r), scale: z([1, 1, 1]) });
    const cam = (id: string, name: string, t: any, extra: any = {}) => ({ id, name, kind: "camera", transform: t, visible: z(true), locked: false, projection: "perspective", focalLengthMm: z(28), orthoHeight: z(10), near: 0.5, far: 2000,
      depthOfField: { enabled: false, focusDistance: z(80), fStop: z(2.8) }, motionBlur: { enabled: false, shutterAngle: 180 }, ...extra });
    const light = (id: string, type: string, p: number[], c: number[], i: number, shadow: boolean) => ({ id, name: id, kind: "light", lightType: type, transform: tr(p), visible: z(true), locked: false, color: z(c), intensity: z(i), castShadow: shadow });
    const objects: any[] = [
      { id: "mc", name: "Mark IV", kind: "model", mediaId: "halo", transform: { position: { value: [0, 0, 0], keyframes: d.hips.map((k: any, i: number) => ({ id: `h${i}`, t: k.t, v: k.v, interp: "bezier" })) }, rotation: z([0, 0, 0]), scale: z([1, 1, 1]) },
        visible: z(true), locked: false, materials: [], castShadow: true, receiveShadow: true, poses: d.poses },
      { id: "aim", name: "Aim", kind: "empty", transform: tr([12, 38, 0]), visible: z(true), locked: false },
      cam("wide", "Wide", tr([75, 50, 95]), { lookAtId: "aim", focalLengthMm: z(35), depthOfField: { enabled: true, focusDistance: z(122), fStop: z(16) } }),
      cam("fist", "Fist cam", { position: z(d.fistCam.position), rotation: z(d.fistCam.rotation), scale: z([1, 1, 1]) }, { parentId: "mc", parentBone: "Right_wrist", focalLengthMm: z(18) }),
      light("key", "directional", [60, 120, 80], [1, 0.95, 0.88, 1], 5, true),
      light("rim", "directional", [-80, 70, -60], [0.6, 0.75, 1, 1], 2.2, false),
      light("fill", "hemisphere", [0, 100, 0], [0.55, 0.6, 0.7, 1], 0.6, false),
    ];
    const scene = { id: "sc", name: "Punch", objects, activeCameraId: "wide", duration: d.duration, unitScale: 0.01,
      environment: { background: { type: "color", color: [0.03, 0.035, 0.045, 1] }, ambient: z([0.5, 0.52, 0.58, 0.8]), groundPlane: { enabled: true, shadowOnly: false, height: 0 } },
      render: { toneMapping: "aces", exposure: z(0.6), shadows: "soft", ambientOcclusion: true, bloom: { enabled: true, strength: 0.35, threshold: 0.9 }, antialias: "msaa4", pathTraced: (location.search.includes("pt") ? { enabled: true, samples: Number(new URLSearchParams(location.search).get("pt")) || 32, bounces: 4 } : undefined) } };
    const S = { width: 1280, height: 720, fps: { num: FPS, den: 1 }, sampleRate: 48000, audioChannels: 2, colorSpace: "rec709", background: [0, 0, 0, 1] };
    const ctf = { position: z([0, 0]), scale: z([1, 1]), rotation: z(0), anchor: z([0, 0]), crop: { left: z(0), right: z(0), top: z(0), bottom: z(0) }, opacity: z(1), blendMode: "normal" };
    const project: any = { formatVersion: 1, id: "p", name: "punch", createdAt: "", modifiedAt: "", bins: [], scenes: [scene], activeSequenceId: "s",
      media: [{ id: "halo", kind: "model3d", name: "Atlasted MK IV.fbx", path: "/x/source/Atlasted MK IV.fbx", sizeBytes: 2982316, duration: 0, importedAt: "" }],
      sequences: [{ id: "s", name: "s", settings: S, markers: [], audioTracks: [], videoTracks: [{ id: "v1", kind: "video", name: "V1", muted: false, solo: false, locked: false, clips: [
        { id: "c1", type: "scene3d", name: "wide", start: 0, duration: d.duration, enabled: true, effects: [], sceneId: "sc", sceneIn: 0, cameraId: "wide", transform: ctf },
        { id: "c2", type: "scene3d", name: "fist", start: d.duration, duration: d.duration, enabled: true, effects: [], sceneId: "sc", sceneIn: 0, cameraId: "fist", transform: ctf },
      ] }] }] };
    const engine: any = createEngine();
    await engine.init({ programCanvas: document.getElementById("c") });
    out.backend = engine.getCapabilities().renderBackend;
    engine.setProject(project);
    const n = Math.round((2 * d.duration) / FD);
    const only = location.hash ? location.hash.slice(1).split(",").map(Number) : null;
    const c = new OffscreenCanvas(1280, 720), g = c.getContext("2d")!;
    for (let i = 0; i < n; i++) {
      if (only && !only.includes(i)) continue;
      P(`frame ${i}/${n}`);
      const t0 = performance.now(); const bmp: ImageBitmap = await engine.renderFrame(Math.round(i * FD + FD / 2)); (out as any)["ms" + i] = Math.round(performance.now() - t0);
      g.drawImage(bmp, 0, 0, 1280, 720);
      const blob = await c.convertToBlob({ type: "image/png" });
      await fetch(`/upload/f${String(i).padStart(4, "0")}.png`, { method: "POST", body: blob });
    }
    out.frames = n; (out as any).pt = (globalThis as any).__ptdbg;
  } catch (e) { out.error = String((e as Error)?.stack ?? e); }
  (window as any).__result = out;
})();
