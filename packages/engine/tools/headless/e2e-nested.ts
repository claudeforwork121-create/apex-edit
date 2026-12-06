// Nested sequences + multicam through the real compositors (WebGPU, and WebGL2 with ?gl).
// Outer 1920x1080: a blue solid on V1 and, on V2, a nested 1280x720 sequence scaled to 50%.
// The nested sequence has V1 red and V2 green (from 1 s): a multicam source.
// Checks pixel colours for the plain nested clip, angle 0 and angle 1.
import createEngine from "../../src/index";

const F = 705_600_000;
const out: Record<string, unknown> = {};
(window as any).apex = { mediaUrl: (p: string) => `/media/${encodeURIComponent(p.split("/").pop()!)}` };
(window as any).apexEngine = {
  invoke: async (ch: string) => {
    switch (ch) {
      case "apex-engine:hello": return { version: "t", platform: "linux", ffmpeg: { available: true, path: "x" }, ffprobe: { available: true, path: "x" } };
      case "apex-engine:subscribe": return undefined;
      case "apex-engine:encoders": return [];
      case "apex-engine:fonts": return ["Arial"];
      default: throw new Error(`no ${ch}`);
    }
  }, send() {}, onEvent: () => () => undefined,
};
if (location.search.includes("gl")) Object.defineProperty(navigator, "gpu", { value: undefined });
const z = (v: unknown) => ({ value: v });
const tf = (scale = 1) => ({ position: z([0, 0]), scale: z([scale, scale]), rotation: z(0), anchor: z([0, 0]), crop: { left: z(0), right: z(0), top: z(0), bottom: z(0) }, opacity: z(1), blendMode: "normal" });
const track = (id: string, kind: string, clips: unknown[]) => ({ id, kind, name: id, clips, muted: false, solo: false, locked: false });
const settings = (w: number, h: number) => ({ width: w, height: h, fps: { num: 30, den: 1 }, sampleRate: 48000, audioChannels: 2, colorSpace: "rec709", background: [0, 0, 0, 1] });
const solid = (id: string, color: number[], start = 0) => ({ id, type: "solid", name: id, start, duration: 10 * F, enabled: true, effects: [], fill: z(color), transform: tf() });

(async () => {
  try {
    const nested = { id: "n", name: "Cams", settings: settings(1280, 720), markers: [], audioTracks: [], multicam: true,
      videoTracks: [track("cam1", "video", [solid("red", [1, 0, 0, 1])]), track("cam2", "video", [solid("green", [0, 1, 0, 1], F)])] };
    const sc = (id: string, start: number, extra: object = {}) => ({ id, type: "sequence", name: id, start, duration: 2 * F, enabled: true, effects: [], sequenceId: "n", sourceIn: F, stream: "video", transform: tf(0.5), ...extra });
    // 0–2 s: plain nested (green on top); 2–4 s: angle 0 (red); 4–6 s: angle 1 (green).
    const outer = { id: "o", name: "Main", settings: settings(1920, 1080), markers: [], audioTracks: [],
      videoTracks: [track("v1", "video", [solid("blue", [0, 0, 1, 1])]), track("v2", "video", [sc("plain", 0), sc("a0", 2 * F, { angle: 0 }), sc("a1", 4 * F, { angle: 1 })])] };
    const project: any = { formatVersion: 1, id: "p", name: "nest", createdAt: "", modifiedAt: "", bins: [], scenes: [], media: [], activeSequenceId: "o", sequences: [outer, nested] };
    const engine: any = createEngine();
    await engine.init({ programCanvas: document.getElementById("c") });
    out.backend = engine.getCapabilities().renderBackend;
    engine.setProject(project);
    const W = 480, H = 270;
    const c = new OffscreenCanvas(W, H), cx = c.getContext("2d", { willReadFrequently: true })!;
    const px = async (t: number) => {
      const bmp: ImageBitmap = await engine.renderFrame(t, { width: W, height: H });
      cx.drawImage(bmp, 0, 0, W, H); bmp.close();
      const p = (x: number, y: number) => Array.from(cx.getImageData(x, y, 1, 1).data.slice(0, 3));
      return { centre: p(W / 2, H / 2), corner: p(10, 10), edgeInside: p(W / 2 - W / 4 + 4, H / 2), edgeOutside: p(W / 2 - W / 4 - 4, H / 2) };
    };
    out.plain = await px(0.5 * F);
    out.angle0 = await px(2.5 * F);
    out.angle1 = await px(4.5 * F);
    const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]!) < 12);
    const R = [255, 0, 0], G = [0, 255, 0], B = [0, 0, 255];
    const fails: string[] = [];
    const s = out as Record<string, { centre: number[]; corner: number[]; edgeInside: number[]; edgeOutside: number[] }>;
    if (!near(s.plain!.centre, G)) fails.push("plain nested: top track (green) not shown");
    if (!near(s.plain!.corner, B)) fails.push("outer background not visible around the 50% nested clip");
    if (!near(s.plain!.edgeInside, G) || !near(s.plain!.edgeOutside, B)) fails.push("nested clip not scaled to 50% / centred");
    if (!near(s.angle0!.centre, R)) fails.push("angle 0 not red");
    if (!near(s.angle1!.centre, G)) fails.push("angle 1 not green");
    out.fails = fails;
    (window as any).__result = { ok: fails.length === 0, ...out };
  } catch (e) {
    (window as any).__result = { ok: false, error: String((e as Error)?.stack ?? e), ...out };
  }
})();
