/**
 * Random-access reads over HTTP range requests (the UI's apex-media:// protocol
 * streams local files with Range support). Reads go through a small LRU of
 * large blocks so per-sample reads during playback cost a handful of fetches
 * per second, with read-ahead for sequential access.
 */
export type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  arrayBuffer(): Promise<ArrayBuffer>;
  headers: { get(name: string): string | null };
}>;

export class RangeReader {
  private blocks = new Map<number, Promise<Uint8Array>>();
  private lastBlock = -1;

  constructor(
    readonly url: string,
    readonly size: number,
    private readonly fetchImpl: FetchLike = (u, i) => fetch(u, i),
    private readonly blockSize = 4 * 1024 * 1024,
    private readonly maxBlocks = 12,
  ) {}

  /** Size via a 1-byte range request (Content-Range: bytes 0-0/SIZE). */
  static async open(url: string, fetchImpl: FetchLike = (u, i) => fetch(u, i), knownSize?: number): Promise<RangeReader> {
    if (knownSize && knownSize > 0) return new RangeReader(url, knownSize, fetchImpl);
    const r = await fetchImpl(url, { headers: { Range: "bytes=0-0" } });
    if (!r.ok) throw new Error(`Can't read media (HTTP ${r.status})`);
    const cr = r.headers.get("content-range");
    const m = cr ? /\/(\d+)\s*$/.exec(cr) : null;
    const size = m ? Number(m[1]) : Number(r.headers.get("content-length") ?? 0);
    await r.arrayBuffer().catch(() => undefined);
    if (!size) throw new Error("Can't determine media size");
    return new RangeReader(url, size, fetchImpl);
  }

  /** One uncached fetch (box headers, moov). */
  async readDirect(offset: number, length: number): Promise<Uint8Array> {
    const end = Math.min(this.size, offset + length) - 1;
    if (end < offset) return new Uint8Array(0);
    const r = await this.fetchImpl(this.url, { headers: { Range: `bytes=${offset}-${end}` } });
    if (!r.ok && r.status !== 206) throw new Error(`Range read failed (HTTP ${r.status})`);
    const buf = new Uint8Array(await r.arrayBuffer());
    // A server that ignores Range returns the whole file; slice defensively.
    if (r.status === 200 && buf.byteLength > end - offset + 1) return buf.subarray(offset, end + 1);
    return buf;
  }

  /** Cached read; may span blocks. */
  async read(offset: number, length: number): Promise<Uint8Array> {
    if (length <= 0) return new Uint8Array(0);
    const first = Math.floor(offset / this.blockSize);
    const last = Math.floor((offset + length - 1) / this.blockSize);
    if (first === last) {
      const b = await this.block(first);
      const start = offset - first * this.blockSize;
      this.readAhead(last);
      return b.subarray(start, start + length);
    }
    const out = new Uint8Array(length);
    let written = 0;
    for (let i = first; i <= last; i++) {
      const b = await this.block(i);
      const blockStart = i * this.blockSize;
      const from = Math.max(offset, blockStart) - blockStart;
      const to = Math.min(offset + length, blockStart + b.byteLength) - blockStart;
      out.set(b.subarray(from, to), written);
      written += to - from;
    }
    this.readAhead(last);
    return out;
  }

  clear(): void { this.blocks.clear(); }

  private readAhead(current: number): void {
    // Sequential access: keep the next block warm.
    if (current === this.lastBlock + 1 || current === this.lastBlock) {
      const next = current + 1;
      if (next * this.blockSize < this.size && !this.blocks.has(next)) void this.block(next).catch(() => undefined);
    }
    this.lastBlock = current;
  }

  private block(i: number): Promise<Uint8Array> {
    const hit = this.blocks.get(i);
    if (hit) {
      this.blocks.delete(i);
      this.blocks.set(i, hit);
      return hit;
    }
    const p = this.readDirect(i * this.blockSize, this.blockSize);
    p.catch(() => this.blocks.delete(i));
    this.blocks.set(i, p);
    while (this.blocks.size > this.maxBlocks) {
      const oldest = this.blocks.keys().next().value as number;
      this.blocks.delete(oldest);
    }
    return p;
  }
}
