import { describe, expect, it } from "vitest";
import { parseDepthModel, runDepthModel } from "../src/mocap-depth";

/** A tiny model in depth.bin layout: conv(k=3) → block(d=3) → out, with known weights. */
function tiny(): Uint8Array {
  const layers: { kind: string; dilation: number; shape: number[]; w: number; b: number }[] = []; const vals: number[] = [];
  const add = (kind: string, dilation: number, shape: number[], w: (i: number) => number, b: number) => { const n = shape[0]! * shape[1]! * shape[2]!; layers.push({ kind, dilation, shape, w: vals.length, b: vals.length + n }); for (let i = 0; i < n; i++) vals.push(w(i)); for (let i = 0; i < shape[0]!; i++) vals.push(b); };
  add("conv", 1, [2, 2, 3], (i) => (i === 1 || i === 10 ? 1 : 0), 0); // identity at the centre tap
  add("conv", 3, [2, 2, 3], () => 0, 0); add("conv", 1, [2, 2, 1], () => 0, 0); // block adds nothing
  add("out", 1, [3, 2, 1], (i) => (i === 0 ? 1 : i === 3 ? 1 : 0), 0.5);
  const head = new TextEncoder().encode(JSON.stringify({ version: 1, joints: [0], rf: 9, layers }));
  const hl = head.length + ((4 - (head.length % 4)) % 4);
  const out = new Uint8Array(4 + hl + vals.length * 4); const dv = new DataView(out.buffer);
  dv.setUint32(0, hl, true); out.set(head, 4); for (let i = hl - 1; i >= head.length; i--) out[4 + i] = 32;
  vals.forEach((v, i) => dv.setFloat32(4 + hl + i * 4, v, true));
  return out;
}

describe("depth model runtime", () => {
  it("parses depth.bin and runs the network over a clip, one output per frame", () => {
    const m = parseDepthModel(tiny());
    expect(m.layers.length).toBe(4); expect(m.rf).toBe(9);
    const frames = Array.from({ length: 20 }, (_v, t) => Float32Array.from([t / 10, -1]));
    const out = runDepthModel(m, frames);
    expect(out.length).toBe(20);
    // relu(x) then out = [x0 + 0.5, x1 + 0.5 (relu'd -1 → 0), 0.5]
    expect(out[7]![0]).toBeCloseTo(0.7 + 0.5, 5); expect(out[7]![1]).toBeCloseTo(0.5, 5); expect(out[7]![2]).toBeCloseTo(0.5, 5);
    expect(out[0]![0]).toBeCloseTo(0.5, 5);
  });
});
