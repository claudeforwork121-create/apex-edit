import { describe, expect, it } from "vitest";
import { stabilizationShake } from "../src/core/stabilize";
import { accumulateScopes } from "../src/engine/scopes";
import { downsamplePeaks } from "../src/media/media-manager";
import { snapDown } from "../src/engine/program-player";

describe("stabilization", () => {
  it("removes jitter around a steady pan and keeps the pan", () => {
    const motions = Array.from({ length: 200 }, (_, i) => ({ dx: 2 + (i % 2 ? 3 : -3), dy: 0, angle: 0, zoom: 0 }));
    const shake = stabilizationShake(motions, 30);
    expect(shake).toHaveLength(200);
    // Mid-clip the smoothed path follows the 2 px/frame pan; residual shake is the ±3 px jitter.
    for (let i = 60; i < 140; i++) expect(Math.abs(shake[i]!.dx)).toBeLessThan(4);
    const mean = shake.slice(60, 140).reduce((a, s) => a + s.dx, 0) / 80;
    expect(Math.abs(mean)).toBeLessThan(1);
  });

  it("returns shake in content-motion terms (vid.stab dx is the inverse)", () => {
    // Camera jumps once: vid.stab says dx = -10 at frame 50, i.e. content moved +10 px.
    const motions = Array.from({ length: 101 }, (_, i) => ({ dx: i === 50 ? -10 : 0, dy: 0, angle: 0, zoom: 0 }));
    const shake = stabilizationShake(motions, 20);
    expect(shake[51]!.dx).toBeGreaterThan(3); // content is right of its smoothed path
    expect(shake[49]!.dx).toBeLessThan(-3);
  });
});

describe("scopes", () => {
  it("bins luma, parade and histogram", () => {
    const px = new Uint8Array([255, 255, 255, 255, 0, 0, 0, 255]); // white, black
    const d = accumulateScopes(px, 2, 1, ["waveform", "histogram", "parade", "vectorscope"]);
    expect(d.waveform![0 * 2 + 0]).toBe(1); // white at top row, column 0
    expect(d.waveform![255 * 2 + 1]).toBe(1); // black at bottom row, column 1
    expect(d.histogram![768 + 255]).toBe(1);
    expect(d.histogram![768 + 0]).toBe(1);
    expect(d.vector![128 * 256 + 128]).toBe(2); // neutral greys sit at the centre
  });
});

describe("waveform peaks", () => {
  it("downsamples min/max pairs", () => {
    const peaks = new Int16Array([-100, 200, -32767, 50, 0, 32767, -5, 5]);
    const out = downsamplePeaks(peaks, 1000, 500, 2);
    expect(out[0]).toBeCloseTo(-1, 4);
    expect(out[1]).toBeCloseTo(200 / 32767, 4);
    expect(out[3]).toBeCloseTo(1, 4);
  });
});

describe("frame snapping", () => {
  it("floors to the frame grid with a small tolerance", () => {
    const fd = 5_880_000; // 120 fps
    expect(snapDown(fd * 10, fd)).toBe(fd * 10);
    expect(snapDown(fd * 10 - 1, fd)).toBe(fd * 10);
    expect(snapDown(fd * 10 + fd / 2, fd)).toBe(fd * 10);
  });
});
