/**
 * MP4/MOV demuxer: reads only the box headers and the moov box over range
 * requests (works for multi-GB files with moov at the end), builds the full
 * sample table with mp4box.js, then reads sample bytes on demand.
 * Fragmented MP4 returns null so the caller falls back to web-demuxer.
 */
import { DataStream, Endianness, MP4BoxBuffer, createFile, type Movie, type Track } from "mp4box";
import { buildSampleTable, sampleDurationUs, sampleTimestampUs, averageFrameDuration, syncAtOrBefore, sampleAt, type SampleTable } from "../../core/frame-index";
import type { RangeReader } from "../range-reader";
import type { EncodedSample, SampleCursor, VideoDemuxer, VideoTrackInfo } from "./types";

export type ChunkFactory<C> = (init: { data: Uint8Array; timestampUs: number; durationUs: number; key: boolean }) => C;

export const webCodecsChunk: ChunkFactory<EncodedVideoChunk> = (i) =>
  new EncodedVideoChunk({ type: i.key ? "key" : "delta", timestamp: i.timestampUs, duration: i.durationUs, data: i.data });

interface TopBox { type: string; offset: number; size: number; headerSize: number }

/** Walk top-level boxes using only their 8/16-byte headers. */
export async function scanTopLevelBoxes(reader: RangeReader, maxBoxes = 100_000): Promise<TopBox[]> {
  const boxes: TopBox[] = [];
  let offset = 0;
  while (offset + 8 <= reader.size && boxes.length < maxBoxes) {
    const h = await reader.readDirect(offset, 16);
    if (h.byteLength < 8) break;
    const dv = new DataView(h.buffer, h.byteOffset, h.byteLength);
    let size = dv.getUint32(0);
    const type = String.fromCharCode(h[4]!, h[5]!, h[6]!, h[7]!);
    let headerSize = 8;
    if (size === 1) {
      if (h.byteLength < 16) break;
      size = Number(dv.getBigUint64(8));
      headerSize = 16;
    } else if (size === 0) {
      size = reader.size - offset;
    }
    if (size < headerSize || !/^[\x20-\x7e]{4}$/.test(type)) break; // corrupt / not ISO-BMFF
    boxes.push({ type, offset, size, headerSize });
    offset += size;
  }
  return boxes;
}

/** Edit list → offset (track timescale) subtracted from cts, or null when there is no usable list. */
export function editListOffset(track: Pick<Track, "edits" | "timescale" | "movie_timescale">): number | null {
  const edits = track.edits;
  if (!edits || edits.length === 0) return null;
  let emptyMovie = 0;
  for (const e of edits) {
    if (e.media_time === -1) { emptyMovie += e.segment_duration; continue; }
    const empty = track.movie_timescale ? (emptyMovie * track.timescale) / track.movie_timescale : 0;
    return e.media_time - empty;
  }
  return null;
}

/** VideoColorSpaceInit from an ISO 'nclx' colr box. */
export function colorSpaceFromNclx(primaries: number, transfer: number, matrix: number, fullRange: boolean): VideoColorSpaceInit {
  // Chromium accepts the newer WebCodecs enum values; TS's lib.dom only lists the oldest ones.
  const P: Record<number, string> = { 1: "bt709", 5: "bt470bg", 6: "smpte170m", 9: "bt2020", 12: "smpte432" };
  const T: Record<number, string> = { 1: "bt709", 6: "smpte170m", 8: "linear", 13: "iec61966-2-1", 16: "pq", 18: "hlg" };
  const M: Record<number, string> = { 0: "rgb", 1: "bt709", 5: "bt470bg", 6: "smpte170m", 9: "bt2020-ncl" };
  const out: VideoColorSpaceInit = { fullRange };
  if (P[primaries]) out.primaries = P[primaries] as VideoColorPrimaries;
  if (T[transfer]) out.transfer = T[transfer] as VideoTransferCharacteristics;
  if (M[matrix]) out.matrix = M[matrix] as VideoMatrixCoefficients;
  return out;
}

interface Mp4Parsed { info: Movie; file: ReturnType<typeof createFile> }

async function parseMoov(reader: RangeReader, boxes: TopBox[]): Promise<Mp4Parsed | null> {
  const moov = boxes.find((b) => b.type === "moov");
  if (!moov) return null;
  const file = createFile();
  let info: Movie | null = null;
  let error: string | null = null;
  file.onReady = (i: Movie) => { info = i; };
  file.onError = (_m: string, msg: string) => { error = msg; };
  const ftyp = boxes.find((b) => b.type === "ftyp");
  if (ftyp && ftyp.size < 4096) {
    const data = await reader.readDirect(ftyp.offset, ftyp.size);
    file.appendBuffer(MP4BoxBuffer.fromArrayBuffer(copyBuffer(data), ftyp.offset));
  }
  // mp4box parses in file order and waits at any gap, so give it the header of every box between
  // the ftyp and the moov (free, wide, mdat...) to step over; the mdat payload is never read here.
  for (const b of boxes) {
    if (b.type === "ftyp" || b.type === "moov" || b.offset > moov.offset) continue;
    const h = await reader.readDirect(b.offset, b.headerSize);
    file.appendBuffer(MP4BoxBuffer.fromArrayBuffer(copyBuffer(h), b.offset));
  }
  if (moov.size > 512 * 1024 * 1024) throw new Error("moov box is unreasonably large");
  const data = await reader.readDirect(moov.offset, moov.size);
  file.appendBuffer(MP4BoxBuffer.fromArrayBuffer(copyBuffer(data), moov.offset));
  file.flush();
  if (error) throw new Error(`MP4 parse error: ${error}`);
  if (!info) return null;
  return { info, file };
}

const copyBuffer = (u: Uint8Array): ArrayBuffer => {
  const ab = new ArrayBuffer(u.byteLength);
  new Uint8Array(ab).set(u);
  return ab;
};

/** Codec configuration record (avcC/hvcC/av1C/vpcC) without its box header. */
function decoderDescription(entry: Record<string, unknown>): Uint8Array | undefined {
  for (const key of ["avcC", "hvcC", "av1C", "vpcC"]) {
    const box = entry[key] as { write?: (s: DataStream) => void } | undefined;
    if (!box?.write) continue;
    const stream = new DataStream(undefined, 0, Endianness.BIG_ENDIAN);
    box.write(stream);
    return new Uint8Array(stream.buffer, 8, stream.byteLength - 8).slice();
  }
  return undefined;
}

function colorFromEntry(entry: Record<string, unknown>): VideoColorSpaceInit | undefined {
  const colrs = (entry.colrs as unknown[] | undefined) ?? (entry.colr ? [entry.colr] : []);
  for (const c of colrs) {
    const b = c as { colour_type?: string; colour_primaries: number; transfer_characteristics: number; matrix_coefficients: number; full_range_flag: number };
    if (b.colour_type === "nclx" || b.colour_type === "nclc") {
      return colorSpaceFromNclx(b.colour_primaries, b.transfer_characteristics, b.matrix_coefficients, !!b.full_range_flag);
    }
  }
  return undefined;
}

export class Mp4Demuxer<C = EncodedVideoChunk> implements VideoDemuxer<C> {
  private constructor(
    private readonly reader: RangeReader,
    readonly info: VideoTrackInfo,
    readonly table: SampleTable,
    private readonly makeChunk: ChunkFactory<C>,
  ) {}

  /** null = not a plain (non-fragmented) MP4/MOV with a video track. */
  static async open<C = EncodedVideoChunk>(reader: RangeReader, makeChunk: ChunkFactory<C>): Promise<Mp4Demuxer<C> | null> {
    const boxes = await scanTopLevelBoxes(reader);
    if (!boxes.some((b) => b.type === "moov")) return null;
    if (boxes.some((b) => b.type === "moof")) return null; // fragmented: web-demuxer handles it
    const parsed = await parseMoov(reader, boxes);
    if (!parsed) return null;
    const track = parsed.info.videoTracks[0];
    if (!track) return null;
    const trak = parsed.file.getTrackById(track.id);
    const samples = trak.samples ?? [];
    if (samples.length === 0) return null;
    const entry = (trak.mdia.minf.stbl.stsd.entries[0] ?? {}) as unknown as Record<string, unknown>;
    const elst = editListOffset(track);
    const table = buildSampleTable(samples.map((s) => ({ cts: s.cts, dts: s.dts, duration: s.duration, isSync: s.is_sync, offset: s.offset, size: s.size })),
      track.timescale, elst ?? 0, { editList: elst !== null });
    const n = table.byPts.length;
    const last = table.byPts[n - 1]!;
    const info: VideoTrackInfo = {
      codec: track.codec,
      codedWidth: track.video?.width ?? track.track_width,
      codedHeight: track.video?.height ?? track.track_height,
      description: decoderDescription(entry),
      colorSpace: colorFromEntry(entry),
      frameDurationUs: Math.max(1, Math.round((averageFrameDuration(table) * 1e6) / table.timescale)),
      durationUs: Math.round(((table.pts[last]! + table.duration[last]!) * 1e6) / table.timescale),
      timeOffsetUs: 0,
    };
    return new Mp4Demuxer(reader, info, table, makeChunk);
  }

  openAt(timeUs: number): SampleCursor<C> {
    const t = (timeUs * this.table.timescale) / 1e6;
    const target = sampleAt(this.table, t);
    return this.cursorFrom(target < 0 ? 0 : syncAtOrBefore(this.table, target));
  }

  /** Cursor from an exact decode index (must be a sync sample for a fresh decoder). */
  cursorFrom(start: number): SampleCursor<C> {
    let i = start;
    let cancelled = false;
    const table = this.table;
    const reader = this.reader;
    const make = this.makeChunk;
    return {
      get position() { return i; },
      cancel: () => { cancelled = true; },
      next: async (): Promise<EncodedSample<C> | null> => {
        if (cancelled || i >= table.pts.length) return null;
        const idx = i++;
        const data = await reader.read(table.offset[idx]!, table.size[idx]!);
        if (cancelled) return null;
        const timeUs = sampleTimestampUs(table, idx);
        const durationUs = sampleDurationUs(table, idx);
        const key = table.isSync[idx] === 1;
        // Copy: the block cache owns the underlying buffer.
        return { chunk: make({ data: data.slice(), timestampUs: timeUs, durationUs, key }), timeUs, durationUs, key, index: idx };
      },
    };
  }

  close(): void { this.reader.clear(); }
}
