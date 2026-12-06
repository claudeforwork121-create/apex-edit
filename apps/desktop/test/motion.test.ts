import { describe, expect, it } from "vitest";
import { evaluate, secondsToFlicks } from "@apex/contract";
import { newTextClip } from "../src/renderer/model/factory";
import { applyMotion } from "../src/renderer/model/motion-presets";
import { TITLE_TEMPLATES } from "../src/renderer/model/templates";
import { newSequence } from "../src/renderer/model/factory";

describe("motion presets", () => {
  it("pop in scales up from small and ends at the clip's own scale; existing later keys survive", () => {
    const c = newTextClip(0); c.duration = secondsToFlicks(3);
    c.transform.scale = { value: [1, 1], keyframes: [{ id: "x", t: secondsToFlicks(2), v: [2, 2], interp: "linear" }] };
    applyMotion(c, "pop", "in", 1920, 1080);
    expect(evaluate(c.transform.scale, 0)[0]).toBeCloseTo(0.6 * evaluate(c.transform.scale, secondsToFlicks(0.3))[0]! / 1, 1);
    expect(c.transform.scale.keyframes!.some((k) => k.id === "x")).toBe(true);
    expect(evaluate(c.transform.opacity, 0)).toBe(0);
  });
  it("fade out ends transparent", () => {
    const c = newTextClip(0); c.duration = secondsToFlicks(2);
    applyMotion(c, "fade", "out", 1920, 1080);
    expect(evaluate(c.transform.opacity, c.duration)).toBe(0);
    expect(evaluate(c.transform.opacity, secondsToFlicks(1))).toBe(1);
  });
});

describe("new title templates", () => {
  it("typewriter lines reveal over time and slam word starts huge", () => {
    const s = newSequence().settings;
    const tw = TITLE_TEMPLATES.find((t) => t.id === "typewriter")!.build(0, s);
    const first = tw[0]! as any;
    expect(evaluate(first.reveal, 0)).toBe(0);
    expect(evaluate(first.reveal, secondsToFlicks(5))).toBe(1);
    const slam = TITLE_TEMPLATES.find((t) => t.id === "slam-word")!.build(0, s)[0]! as any;
    expect(evaluate(slam.transform.scale, 0)[0]).toBeGreaterThan(2);
  });
});
