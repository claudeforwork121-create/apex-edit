/**
 * Streaming demuxer for everything mp4box doesn't cover (MKV/WebM, MPEG-TS,
 * AVI, MXF, fragmented MP4): FFmpeg's libavformat compiled to WASM
 * (web-demuxer), reading the file lazily over range requests.
 */
import { AVSeekFlag, WebDemuxer } from "web-demuxer";
import type { EncodedSample, SampleCursor, VideoDemuxer, VideoTrackInfo } from "./types";

export class GenericDemuxer implements VideoDemuxer<EncodedVideoChunk> {
  readonly table = null;

  private constructor(private readonly demuxer: WebDemuxer, readonly info: VideoTrackInfo, private readonly config: VideoDecoderConfig) {}

  get decoderConfig(): VideoDecoderConfig { return this.config; }

  static async open(url: string, wasmUrl: string): Promise<GenericDemuxer> {
    // The demuxer reads from a worker, which can't resolve page-relative URLs.
    const base = typeof location !== "undefined" ? location.href : undefined;
    if (base) { try { url = new URL(url, base).href; wasmUrl = new URL(wasmUrl, base).href; } catch { /* keep as is */ } }
    const demuxer = new WebDemuxer({ wasmFilePath: wasmUrl });
    try {
      await demuxer.load(url);
      const stream = await demuxer.getMediaStream("video");
      const config = await demuxer.getDecoderConfig("video");
      const fps = parseFps(stream.avg_frame_rate) || parseFps(stream.r_frame_rate) || 30;
      const startUs = Math.round((Number.isFinite(stream.start_time) ? stream.start_time : 0) * 1e6);
      const info: VideoTrackInfo = {
        codec: config.codec,
        codedWidth: config.codedWidth ?? stream.width,
        codedHeight: config.codedHeight ?? stream.height,
        description: config.description ? toU8(config.description) : undefined,
        colorSpace: config.colorSpace,
        frameDurationUs: Math.round(1e6 / fps),
        durationUs: Math.round((stream.duration || 0) * 1e6),
        timeOffsetUs: startUs,
      };
      return new GenericDemuxer(demuxer, info, config);
    } catch (e) {
      demuxer.destroy();
      throw e;
    }
  }

  openAt(timeUs: number): SampleCursor<EncodedVideoChunk> {
    const startSec = Math.max(0, (timeUs + this.info.timeOffsetUs) / 1e6);
    const stream = this.demuxer.read("video", startSec, 0, AVSeekFlag.AVSEEK_FLAG_BACKWARD);
    const reader = stream.getReader();
    let cancelled = false;
    const offset = this.info.timeOffsetUs;
    const fallbackDur = this.info.frameDurationUs;
    return {
      position: -1,
      cancel: () => { cancelled = true; void reader.cancel().catch(() => undefined); },
      next: async (): Promise<EncodedSample<EncodedVideoChunk> | null> => {
        if (cancelled) return null;
        const r = await reader.read();
        if (r.done || cancelled) return null;
        const chunk = r.value;
        return {
          chunk,
          timeUs: chunk.timestamp - offset,
          durationUs: chunk.duration ?? fallbackDur,
          key: chunk.type === "key",
          index: -1,
        };
      },
    };
  }

  close(): void { this.demuxer.destroy(); }
}

function parseFps(s: string | undefined): number {
  if (!s) return 0;
  const [n, d] = s.split("/").map(Number);
  if (!n || !Number.isFinite(n)) return 0;
  const v = d ? n / d : n;
  return v > 0 && v < 1000 ? v : 0;
}

function toU8(d: AllowSharedBufferSource): Uint8Array {
  if (d instanceof Uint8Array) return d;
  if (ArrayBuffer.isView(d)) return new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
  return new Uint8Array(d as ArrayBuffer);
}
