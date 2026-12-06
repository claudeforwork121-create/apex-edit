// HDR preview: an HDR (PQ) sequence on an extended-range WebGPU canvas keeps values above SDR white
// instead of tone-mapping them. Checks the canvas configuration, the extended-sRGB output encode,
// and that presenting to the HDR surface raises no WebGPU errors.
import createEngine from "../../src/index";
import { previewOutput } from "../../src/engine/program-player";

const F = 705_600_000;
const out: Record<string, unknown> = {};
const errors: string[] = [];
(window as any).apexEngine = {
  invoke: async (ch: string) => {
    switch (ch) {
      case "apex-engine:hello": return { version: "t", platform: "linux", ffmpeg: { available: true, path: "x" }, ffprobe: { available: true, path: "x" } };
      case "apex-engine:subscribe": return undefined;
      case "apex-engine:encoders": return [];
      case "apex-engine:fonts": return ["Arial"];
      case "apex-engine:find-proxy": return null;
      default: throw new Error(`no ${ch}`);
    }
  }, send() {}, onEvent: () => () => undefined,
};
const z = (v: unknown) => ({ value: v });
const ctf = { position: z([0, 0]), scale: z([1, 1]), rotation: z(0), anchor: z([0, 0]), crop: { left: z(0), right: z(0), top: z(0), bottom: z(0) }, opacity: z(1), blendMode: "normal" };
const origWarn = console.warn;
console.warn = (...a: unknown[]) => { if (String(a[0]).includes("WebGPU")) errors.push(String(a[0])); origWarn(...a); };

(async () => {
  try {
    const S = { width: 320, height: 180, fps: { num: 30, den: 1 }, sampleRate: 48000, audioChannels: 2, colorSpace: "rec2020-pq", background: [0, 0, 0, 1] };
    const solid = (id: string, x: number, c: number[]) => ({ id, type: "solid", name: id, start: 0, duration: F, enabled: true, effects: [], fill: z(c),
      transform: { ...ctf, position: z([x, 0]), scale: z([0.5, 1]) } });
    const project: any = { formatVersion: 1, id: "p", name: "p", createdAt: "", modifiedAt: "", bins: [], scenes: [], media: [], activeSequenceId: "s",
      sequences: [{ id: "s", name: "s", settings: S, markers: [], audioTracks: [], videoTracks: [
        { id: "v1", kind: "video", name: "V1", muted: false, solo: false, locked: false, clips: [solid("white", -80, [1, 1, 1, 1])] },
        { id: "v2", kind: "video", name: "V2", muted: false, solo: false, locked: false, clips: [solid("grey", 80, [0.5, 0.5, 0.5, 1])] }] }] };
    const engine: any = createEngine();
    await engine.init({ programCanvas: document.getElementById("c") });
    engine.setProject(project);
    engine.resizeProgram(320, 180, 1);
    const comp = engine.comp;
    out.backend = comp?.kind;
    out.hdrActive = engine.setHdrPreview(true);
    const ctx = (document.getElementById("c") as HTMLCanvasElement).getContext("webgpu") as any;
    out.canvasConfig = ctx?.getConfiguration?.() ? { format: ctx.getConfiguration().format, toneMapping: ctx.getConfiguration().toneMapping?.mode } : null;
    await engine.seek(F / 2);
    await new Promise((r) => setTimeout(r, 500));
    const seq = project.sequences[0];
    const px = async (o: any) => { const p: Uint8Array = await comp.readPixels("program", 320, 180, o); const at = (x: number) => p[(90 * 320 + x) * 4]!; return { white: at(60), grey: at(240) }; };
    out.sdr = await px(previewOutput(seq, false));
    out.hdr = await px(previewOutput(seq, true));
    out.sdrSeqOnHdr = previewOutput({ ...seq, settings: { ...seq.settings, colorSpace: "rec709" } }, true).transfer;
    engine.setHdrPreview(false);
    out.afterOff = ctx?.getConfiguration?.()?.toneMapping?.mode ?? "standard";
    await new Promise((r) => setTimeout(r, 200));
    out.errors = errors;
    const fails: string[] = [];
    const sdr = out.sdr as any, hdr = out.hdr as any;
    // White (100 nits, linear 1.0) is tone-mapped below 255 on SDR; on the HDR canvas it is SDR white and highlights continue past it.
    if (!(sdr.white < 250)) fails.push("SDR preview didn't tone-map white");
    if (!(hdr.white >= 254)) fails.push("HDR encode didn't keep white at full");
    // Linear 0.5 grey passes through untouched (sRGB-encoded 0.735 → 187), where the tone curve lifts it.
    if (Math.abs(hdr.grey - 187) > 3) fails.push("HDR mid-grey altered");
    if (!(sdr.grey !== hdr.grey)) fails.push("SDR preview not tone-mapped");
    if (out.sdrSeqOnHdr !== 1) fails.push("SDR sequence must stay sRGB");
    if (errors.length) fails.push("WebGPU errors");
    if (out.backend === "webgpu" && out.hdrActive && out.canvasConfig && (out.canvasConfig as any).format !== "rgba16float") fails.push("HDR canvas isn't float");
    out.fails = fails;
    (window as any).__result = { ok: fails.length === 0, ...out };
  } catch (e) {
    (window as any).__result = { ok: false, error: String((e as Error)?.stack ?? e), ...out };
  }
})();
