// Renders every look preset over two test images and uploads the frames (contact sheet made outside).
import createEngine from "../../src/index";
import { captionClips, CAPTION_STYLES } from "../../../../apps/desktop/src/renderer/model/captions";
const F = 705_600_000;
const out: Record<string, unknown> = {};
(window as any).apex = { mediaUrl: (p: string) => `/media/${encodeURIComponent(p.split("/").pop()!)}` };
(window as any).apexEngine = {
  invoke: async (ch: string) => {
    switch (ch) {
      case "apex-engine:hello": return { version: "t", platform: "linux", ffmpeg: { available: true, path: "x" }, ffprobe: { available: true, path: "x" } };
      case "apex-engine:subscribe": return undefined;
      case "apex-engine:stat": return { exists: true, isFile: true, sizeBytes: 1000, mtimeMs: 1 };
      case "apex-engine:encoders": return [];
      case "apex-engine:fonts": return ["Arial"];
      case "apex-engine:find-proxy": return null;
      default: throw new Error(`no ${ch}`);
    }
  }, send() {}, onEvent: () => () => undefined,
};
(async () => {
  try {
    const z = (v: unknown) => ({ value: v });
    const ctf = { position: z([0, 0]), scale: z([1, 1]), rotation: z(0), anchor: z([0, 0]), crop: { left: z(0), right: z(0), top: z(0), bottom: z(0) }, opacity: z(1), blendMode: "normal" };
    const S = { width: 1280, height: 720, fps: { num: 30, den: 1 }, sampleRate: 48000, audioChannels: 2, colorSpace: "rec709", background: [0, 0, 0, 1] };
    const engine: any = createEngine();
    await engine.init({ programCanvas: document.getElementById("c") });
    const c = new OffscreenCanvas(640, 360), g = c.getContext("2d")!;
    let i = 0;
    const seqObj: any = { settings: S };
    for (const st of CAPTION_STYLES) {
      const caps = captionClips([{ start: 0.2, end: 1, text: st.id === "subtitle" ? "I'm pretty sure we're being bombed right now." : "we're being bombed", speaker: i % 3 === 1 ? 1 : 0 }], 0, st, seqObj);
      caps[0]!.id = "cap";
      const project: any = { formatVersion: 1, id: "p", name: "p", createdAt: "", modifiedAt: "", bins: [], scenes: [], activeSequenceId: "s",
        media: [{ id: "im", kind: "image", name: "look2.png", path: "/x/look2.png", sizeBytes: 1000, duration: 0, importedAt: "", video: { codec: "png", width: 1280, height: 720, fps: { num: 30, den: 1 }, pixelFormat: "rgba", bitDepth: 8 } }],
        sequences: [{ id: "s", name: "s", settings: S, markers: [], audioTracks: [], videoTracks: [
          { id: "v1", kind: "video", name: "V1", muted: false, solo: false, locked: false, clips: [{ id: "c1", type: "media", name: "i", start: 0, duration: F, enabled: true, effects: [], mediaId: "im", sourceIn: 0, speed: 1, timeInterpolation: "nearest", stream: "video", transform: ctf }] },
          { id: "v2", kind: "video", name: "Captions", muted: false, solo: false, locked: false, clips: caps },
        ] }] };
      engine.setProject(project);
      const bmp: ImageBitmap = await engine.renderFrame(Math.round(F * 0.6), { width: 640, height: 360 });
      g.drawImage(bmp, 0, 0);
      await fetch(`/upload/cap${String(i++).padStart(2, "0")}-${st.id}.png`, { method: "POST", body: await c.convertToBlob({ type: "image/png" }) });
    }
    out.n = i;
  } catch (e) { out.error = String((e as Error)?.stack ?? e); }
  (window as any).__result = out;
})();
