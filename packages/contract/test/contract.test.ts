import { describe, it, expect } from "vitest";
import { evaluate, frameDuration, formatTimecode, secondsToFlicks, snapToFrame, COMMON_FRAME_RATES, FLICKS_PER_SECOND } from "../src";
import type { Animatable } from "../src";

describe("time", () => {
  it("every common frame rate has an integer frame duration in flicks", () => {
    for (const { fps } of COMMON_FRAME_RATES) {
      const exact = (FLICKS_PER_SECOND * fps.den) / fps.num;
      expect(Number.isInteger(exact)).toBe(true);
      expect(frameDuration(fps)).toBe(exact);
    }
  });
  it("formats timecode at 120 fps", () => {
    const fps = { num: 120, den: 1 };
    expect(formatTimecode(secondsToFlicks(61) + frameDuration(fps) * 7, fps)).toBe("00:01:01:007");
  });
  it("snaps to frames", () => {
    const fps = { num: 24, den: 1 };
    expect(snapToFrame(frameDuration(fps) * 3 + 10, fps)).toBe(frameDuration(fps) * 3);
  });
});

describe("evaluate", () => {
  const k = (t: number, v: number, interp: "linear" | "bezier" | "hold" = "linear") => ({ id: String(t), t, v, interp });
  it("returns constant value without keys", () => {
    expect(evaluate({ value: 5 }, 100)).toBe(5);
  });
  it("interpolates linearly and clamps", () => {
    const a: Animatable<number> = { value: 0, keyframes: [k(0, 0), k(100, 10)] };
    expect(evaluate(a, 50)).toBeCloseTo(5);
    expect(evaluate(a, -10)).toBe(0);
    expect(evaluate(a, 1000)).toBe(10);
  });
  it("holds", () => {
    const a: Animatable<number> = { value: 0, keyframes: [k(0, 0, "hold"), k(100, 10)] };
    expect(evaluate(a, 99)).toBe(0);
  });
  it("bezier passes through endpoints and is eased", () => {
    const a: Animatable<number> = { value: 0, keyframes: [k(0, 0, "bezier"), k(100, 10, "bezier")] };
    expect(evaluate(a, 0)).toBe(0);
    expect(evaluate(a, 50)).toBeCloseTo(5, 3);
    expect(evaluate(a, 10)).toBeLessThan(1); // ease-in
  });
  it("interpolates vectors", () => {
    const a: Animatable<[number, number, number]> = {
      value: [0, 0, 0],
      keyframes: [{ id: "a", t: 0, v: [0, 0, 0], interp: "linear" }, { id: "b", t: 10, v: [10, 20, 30], interp: "linear" }],
    };
    expect(evaluate(a, 5)).toEqual([5, 10, 15]);
  });
});

import { clipSourceTime, rampSourceOffset } from "../src";
describe("speed ramps", () => {
  const F = 705_600_000;
  it("constant ramp equals plain speed", () => {
    expect(rampSourceOffset({ value: 2 }, F)).toBe(2 * F);
  });
  it("linear 1x -> 3x over 1 s integrates to 2 s of source", () => {
    const ramp = { value: 1, keyframes: [{ id: "a", t: 0, v: 1, interp: "linear" as const }, { id: "b", t: F, v: 3, interp: "linear" as const }] };
    expect(rampSourceOffset(ramp, F) / F).toBeCloseTo(2, 4);
    // after the last key the speed stays 3x
    expect(rampSourceOffset(ramp, 2 * F) / F).toBeCloseTo(5, 4);
    expect(clipSourceTime({ start: F, sourceIn: 10, speed: 1, speedRamp: ramp }, 2 * F)).toBe(10 + rampSourceOffset(ramp, F));
  });
});

describe("numeric-list string interpolation", () => {
  it("interpolates mask paths point by point", () => {
    const a = { value: "0,0;1,1", keyframes: [
      { id: "a", t: 0, v: "0,0;1,1", interp: "linear" as const },
      { id: "b", t: 100, v: "1,0;0,1", interp: "linear" as const },
    ] };
    expect(evaluate(a, 50)).toBe("0.5,0;0.5,1");
  });
  it("holds non-numeric strings", () => {
    const a = { value: "a", keyframes: [{ id: "a", t: 0, v: "a", interp: "linear" as const }, { id: "b", t: 10, v: "b", interp: "linear" as const }] };
    expect(evaluate(a, 5)).toBe("a");
  });
});
