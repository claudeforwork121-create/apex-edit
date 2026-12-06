/// <reference lib="webworker" />
/** Decodes 16-bit PNGs (normal maps) off the main thread into flipped RGBA half floats. */
import { decode } from "fast-png";

const toHalf = (() => {
  const f = new Float32Array(1), i = new Uint32Array(f.buffer);
  return (v: number): number => {
    f[0] = v; const x = i[0]!;
    const s = (x >>> 16) & 0x8000, e = ((x >>> 23) & 0xff) - 112, m = x & 0x7fffff;
    if (e <= 0) return s | ((m | 0x800000) >>> (1 - e + 13)); // subnormal
    if (e >= 31) return s | 0x7c00;
    return s | (e << 10) | ((m + 0x1000) >>> 13);
  };
})();
let lut: Uint16Array | null = null;

self.onmessage = (ev: MessageEvent<{ id: number; buf: ArrayBuffer }>) => {
  const { id, buf } = ev.data;
  try {
    const img = decode(new Uint8Array(buf));
    if (img.depth !== 16) { postMessage({ id, skip: true }); return; }
    if (!lut) { lut = new Uint16Array(65536); for (let k = 0; k < 65536; k++) lut[k] = toHalf(k / 65535); }
    const { width: w, height: h, channels: ch } = img;
    const src = img.data as Uint16Array, one = toHalf(1);
    const out = new Uint16Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      const sy = h - 1 - y;
      for (let x = 0; x < w; x++) {
        const si = (sy * w + x) * ch, di = (y * w + x) * 4;
        if (ch >= 3) { out[di] = lut[src[si]!]!; out[di + 1] = lut[src[si + 1]!]!; out[di + 2] = lut[src[si + 2]!]!; }
        else { const v = lut[src[si]!]!; out[di] = out[di + 1] = out[di + 2] = v; }
        out[di + 3] = ch === 4 ? lut[src[si + 3]!]! : ch === 2 ? lut[src[si + 1]!]! : one;
      }
    }
    postMessage({ id, w, h, data: out }, [out.buffer]);
  } catch (e) {
    postMessage({ id, error: String(e) });
  }
};
