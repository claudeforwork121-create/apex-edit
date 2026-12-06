/**
 * Renderer side of export: mixes the audio to a temp PCM file, renders every
 * frame exactly (full-res originals), packs it on the GPU into the encoder's
 * raw pixel format and streams it to FFmpeg in main with back-pressure.
 */
import {
  flicksToSeconds, frameDuration, type ExportHandle, type ExportJob, type ExportProgress, type Sequence,
} from "@apex/contract";
import type { ExporterContext } from "../engine/real-engine";
import { TRANSFER_HLG, TRANSFER_PQ, TRANSFER_SRGB, type OutputSpec, type RawFormat } from "../render/plan";
import { encoderInfo, resolveEncoder } from "./encoder-catalog";
import { rawInputFormatFor } from "./ffmpeg-args";

/** Let input, IPC and rendering tasks run between export frames. */
const yieldToEventLoop = (): Promise<void> => new Promise((r) => {
  const ch = new MessageChannel();
  ch.port1.onmessage = () => { ch.port1.close(); r(); };
  ch.port2.postMessage(0);
});

class Cancelled extends Error { constructor() { super("Export cancelled"); } }

export function exportOutputSpec(colorSpace: NonNullable<ExportJob["video"]>["colorSpace"]): OutputSpec {
  if (colorSpace === "rec2020-pq") return { transfer: TRANSFER_PQ, gamut: "rec2020", toneMap: false };
  if (colorSpace === "rec2020-hlg") return { transfer: TRANSFER_HLG, gamut: "rec2020", toneMap: false };
  return { transfer: TRANSFER_SRGB, gamut: "rec709", toneMap: false };
}

/** Frame times (flicks) covering [start, end) at the export frame rate. */
export function exportFrameTimes(start: number, end: number, fd: number): { count: number; at: (i: number) => number } {
  const count = Math.max(0, Math.ceil((end - start) / fd - 1e-6));
  return { count, at: (i) => start + i * fd };
}

export function createExporter(ctx: ExporterContext): (job: ExportJob, onProgress: (p: ExportProgress) => void) => ExportHandle {
  return (job, onProgress) => {
    let cancelled = false;
    let sessionId: string | null = null;
    const done = run().catch(async (e: unknown) => {
      ctx.offline.temporalSamples = 1;
      if (sessionId && ctx.bridge) await ctx.bridge.invoke("apex-engine:export-cancel", sessionId).catch(() => undefined);
      throw e instanceof Cancelled || cancelled ? new Error("Export cancelled") : e;
    });
    done.catch(() => undefined); // the caller awaits `done`; avoid unhandled-rejection noise if it doesn't

    async function run(): Promise<{ outputPath: string; durationSec: number; sizeBytes: number }> {
      const bridge = ctx.bridge;
      if (!bridge) throw new Error("Export needs the app's main process (FFmpeg)");
      const project = ctx.project();
      const seq: Sequence | undefined = project?.sequences.find((s) => s.id === job.sequenceId);
      if (!seq) throw new Error("The sequence to export wasn't found");
      if (!job.video && !job.audio) throw new Error("Choose video, audio, or both");
      const start = Math.max(0, job.range.start), end = Math.max(start, job.range.end);
      if (end <= start) throw new Error("The export range is empty");
      const check = () => { if (cancelled) throw new Cancelled(); };
      const t0 = performance.now();
      const progress = (p: Omit<ExportProgress, "fps" | "etaSec"> & { fps?: number; etaSec?: number }) =>
        onProgress({ fps: 0, etaSec: 0, ...p });

      const fps = job.video?.fps ?? seq.settings.fps;
      const fd = frameDuration(fps);
      const frames = exportFrameTimes(start, end, fd);
      progress({ framesDone: 0, framesTotal: frames.count, phase: "preparing" });

      // 1. Encoder choice (hardware may be missing on this machine).
      const effectiveJob: ExportJob = { ...job, video: job.video ? { ...job.video } : undefined };
      if (effectiveJob.video) {
        const usable = new Set(ctx.encoders().map((e) => e.id));
        const tenBitIds = new Set(ctx.encoders().filter((e) => e.tenBit).map((e) => e.id));
        const r = resolveEncoder(effectiveJob.video.encoderId, usable, effectiveJob.video.tenBit, usable.size ? (id) => tenBitIds.has(id) : undefined);
        if (r.substituted) {
          effectiveJob.video.encoderId = r.id;
          ctx.emit("warning", { code: "encoder-substituted", message: r.note ?? `Using ${r.id}` });
        }
        if (effectiveJob.video.alpha && !encoderInfo(r.id)?.alpha) effectiveJob.video.alpha = false;
      }

      // 2. Audio mix → temp float PCM.
      let audioPcmPath: string | undefined;
      let audioSampleRate: number | undefined;
      const audio = ctx.audio();
      if (job.audio && !audio) ctx.emit("warning", { code: "export-no-audio", message: "Audio is unavailable in this session, so the export has no sound." });
      if (job.audio && audio) {
        audioSampleRate = audio.sampleRate;
        audioPcmPath = await bridge.invoke("apex-engine:write-temp", "export-audio.f32", new Uint8Array(0));
        let pending: Uint8Array[] = [];
        let pendingBytes = 0;
        const flush = async () => {
          if (!pendingBytes) return;
          const buf = new Uint8Array(pendingBytes);
          let o = 0;
          for (const p of pending) { buf.set(p, o); o += p.byteLength; }
          pending = []; pendingBytes = 0;
          await bridge.invoke("apex-engine:append-temp", audioPcmPath!, buf);
        };
        await audio.mixRange(seq, start, end, async (l, r, n) => {
          const inter = new Float32Array(n * 2);
          for (let i = 0; i < n; i++) { inter[i * 2] = l[i]!; inter[i * 2 + 1] = r[i]!; }
          pending.push(new Uint8Array(inter.buffer));
          pendingBytes += inter.byteLength;
          if (pendingBytes >= 4 * 1024 * 1024) await flush();
          if (!job.video) progress({ framesDone: 0, framesTotal: frames.count, phase: "preparing" });
        }, () => cancelled);
        await flush();
      }
      check();

      // 3. FFmpeg session.
      const v = effectiveJob.video;
      const comp = ctx.compositor();
      if (v && !comp) throw new Error("The renderer isn't available");
      const pixFmt: RawFormat | null = v ? rawInputFormatFor(v) as RawFormat : null;
      const W = v ? Math.max(2, Math.round(v.width / 2) * 2) : 0, H = v ? Math.max(2, Math.round(v.height / 2) * 2) : 0;
      sessionId = await bridge.invoke("apex-engine:export-start", {
        job: effectiveJob,
        ...(v && pixFmt ? { video: { kind: "raw" as const, pixFmt, width: W, height: H } } : {}),
        ...(audioPcmPath ? { audioPcmPath, audioSampleRate, audioChannels: 2 as const } : {}),
        totalFrames: v ? frames.count : 0,
      });

      // 4. Frames.
      if (v && comp && pixFmt) {
        const out = exportOutputSpec(v.colorSpace);
        const straight = !!v.alpha;
        const background: [number, number, number, number] | undefined = straight ? [0, 0, 0, 0] : undefined;
        const scale = Math.min(Math.max(W / seq.settings.width, H / seq.settings.height), comp.maxTextureSize / seq.settings.width, comp.maxTextureSize / seq.settings.height);
        let lastPreview = 0;
        const renderStart = performance.now();
        ctx.offline.temporalSamples = Math.max(1, Math.min(64, Math.round(job.temporalSamples || 1)));
        for (let i = 0; i < frames.count; i++) {
          check();
          const t = frames.at(i);
          let preview: ImageBitmap | undefined;
          const data = await ctx.offline.renderThen(seq, t, scale, async () => {
            const px = await comp.readRaw(pixFmt, W, H, out, straight);
            const now = performance.now();
            if (now - lastPreview > 500) {
              lastPreview = now;
              const pw = 320, ph = Math.max(2, Math.round((320 * H) / W));
              preview = await comp.toBitmap("offline", pw, ph, { transfer: TRANSFER_SRGB, gamut: "rec709", toneMap: out.transfer !== TRANSFER_SRGB }).catch(() => undefined);
            }
            return px;
          }, background);
          bridge.send("apex-engine:export-data", sessionId, data);
          await yieldToEventLoop(); // keep the UI responsive while exporting
          if (i % 4 === 3) await bridge.invoke("apex-engine:export-drain", sessionId);
          const elapsed = (performance.now() - renderStart) / 1000;
          const rate = (i + 1) / Math.max(1e-3, elapsed);
          progress({ framesDone: i + 1, framesTotal: frames.count, phase: "rendering", fps: rate, etaSec: (frames.count - i - 1) / Math.max(1e-3, rate), ...(preview ? { preview } : {}) });
        }
      }
      ctx.offline.temporalSamples = 1;
      check();
      progress({ framesDone: frames.count, framesTotal: frames.count, phase: "muxing" });
      const res = await bridge.invoke("apex-engine:export-finish", sessionId);
      sessionId = null;
      progress({ framesDone: frames.count, framesTotal: frames.count, phase: "done", fps: frames.count / Math.max(1e-3, (performance.now() - t0) / 1000) });
      return { outputPath: res.outputPath, durationSec: res.durationSec || flicksToSeconds(end - start), sizeBytes: res.sizeBytes };
    }

    return {
      done,
      cancel: () => { cancelled = true; },
    };
  };
}
