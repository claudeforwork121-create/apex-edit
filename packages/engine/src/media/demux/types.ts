/** Demuxer abstraction shared by the mp4box (indexed) and web-demuxer (streaming) paths. */
import type { SampleTable } from "../../core/frame-index";

export interface VideoTrackInfo {
  /** WebCodecs codec string, e.g. "hvc1.2.4.L153.B0". */
  codec: string;
  codedWidth: number;
  codedHeight: number;
  description?: Uint8Array;
  colorSpace?: VideoColorSpaceInit;
  /** Average frame duration (µs). */
  frameDurationUs: number;
  durationUs: number;
  /** Media time of the first presented frame in demuxer timestamps (µs); subtract to get media time. */
  timeOffsetUs: number;
}

/** One encoded sample, ready for VideoDecoder.decode(). */
export interface EncodedSample<C = EncodedVideoChunk> {
  chunk: C;
  /** Media time (µs, offset-corrected). */
  timeUs: number;
  durationUs: number;
  key: boolean;
  /** Decode-order index when the demuxer is indexed, else -1. */
  index: number;
}

export interface SampleCursor<C = EncodedVideoChunk> {
  next(): Promise<EncodedSample<C> | null>;
  cancel(): void;
  /** Decode index of the next sample (indexed demuxers), else -1. */
  readonly position: number;
}

export interface VideoDemuxer<C = EncodedVideoChunk> {
  readonly info: VideoTrackInfo;
  /** Full sample table when known (mp4/mov), enabling exact seek planning. */
  readonly table: SampleTable | null;
  /** Cursor over samples in decode order from the sync sample at/before timeUs (media time). */
  openAt(timeUs: number): SampleCursor<C>;
  close(): void;
}
