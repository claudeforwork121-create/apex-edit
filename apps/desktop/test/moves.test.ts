import { describe, expect, it } from "vitest";
import { buildMannequin, quatFromAxisAngle, secondsToFlicks, type MediaAsset, type Quat, type SourceFrame } from "@apex/contract";
import { entryOf, makeMove, moveFrames, moveSeconds, parseIndex, parseMove, searchMoves } from "../src/renderer/model/moves";
import { bakeFrames, writeBaked } from "../src/renderer/model/copy-motion";

const bones = buildMannequin().bones;
const angleZ = (q: Quat) => (2 * Math.atan2(q[2], q[3]) * 180) / Math.PI;
const angleY = (q: Quat) => (2 * Math.atan2(q[1], q[3]) * 180) / Math.PI;

/** One second at 10 fps: the left arm swings ±20° about Z, the hips walk 1 m forward and turn `turn`°. */
function clip(turn = 0): SourceFrame[] {
  return Array.from({ length: 11 }, (_v, i) => ({
    rot: { LeftArm: quatFromAxisAngle([0, 0, 1], 20 * Math.sin((i / 10) * 2 * Math.PI)), Hips: quatFromAxisAngle([0, 1, 0], (turn * i) / 10) },
    hips: [0, 1, i / 10],
  }));
}

describe("my moves", () => {
  it("saves and reads back a move", () => {
    const m = makeMove("m1", "  Swing ", { bones, frames: clip(), fps: 10 }, "Figure · Walk", "2026-12-11T00:00:00Z");
    expect(m.name).toBe("Swing");
    const back = parseMove(JSON.stringify(m))!;
    expect(back.frames).toHaveLength(11);
    expect(moveSeconds(back)).toBeCloseTo(1, 6);
    expect(entryOf(back)).toEqual({ id: "m1", name: "Swing", seconds: 1, created: "2026-12-11T00:00:00Z", from: "Figure · Walk" });
    expect(parseMove("{nope")).toBeNull();
    expect(parseMove(JSON.stringify({ version: 2 }))).toBeNull();
    expect(parseIndex("garbage")).toEqual([]);
    expect(parseIndex(JSON.stringify([entryOf(back), { bad: 1 }]))).toHaveLength(1);
    expect(searchMoves([entryOf(back), { id: "b", name: "Jump", seconds: 1, created: "" }], "swing walk").map((e) => e.id)).toEqual(["m1"]);
  });

  it("plays faster, bigger and smaller", () => {
    const m = makeMove("m", "Swing", { bones, frames: clip(), fps: 10 }, undefined, "");
    expect(moveFrames(m, { speed: 2, size: 1, repeat: 1 }).fps).toBe(20);
    const peak = (size: number) => Math.max(...moveFrames(m, { speed: 1, size, repeat: 1 }).frames.map((f) => Math.abs(angleZ(f.rot.LeftArm!))));
    const p1 = peak(1);
    expect(p1).toBeCloseTo(20 * Math.sin(0.4 * Math.PI), 3); // the sampled peak
    expect(peak(1.5) / p1).toBeCloseTo(1.5, 2);
    expect(peak(0.5) / p1).toBeCloseTo(0.5, 2);
  });

  it("repeats carry on walking and turning from where the last pass ended", () => {
    const walk = moveFrames(makeMove("w", "Walk", { bones, frames: clip(), fps: 10 }, undefined, ""), { speed: 1, size: 1, repeat: 3 });
    expect(walk.frames).toHaveLength(31);
    expect(walk.frames[30]!.hips![2]).toBeCloseTo(3, 5);
    expect(walk.frames[30]!.hips![1]).toBeCloseTo(1, 5);
    const turn = moveFrames(makeMove("t", "Turn", { bones, frames: clip(90), fps: 10 }, undefined, ""), { speed: 1, size: 1, repeat: 2 });
    // Second pass faces 90° further round and walks off sideways.
    expect(angleY(turn.frames[20]!.rot.Hips!)).toBeCloseTo(180, 3);
    expect(turn.frames[20]!.hips![0]).toBeCloseTo(1, 5);
    expect(turn.frames[20]!.hips![2]).toBeCloseTo(1, 5);
  });

  it("goes on another character from the playhead", () => {
    const m = makeMove("w", "Walk", { bones, frames: clip(), fps: 10 }, undefined, "");
    const tb = buildMannequin({ height: 1.6 }).bones;
    const asset = { id: "t", name: "Short", model: { bones: tb } } as unknown as MediaAsset;
    const o = { poses: {} } as never;
    const r = bakeFrames(moveFrames(m, { speed: 2, size: 1, repeat: 2 }), { asset, motion: { bones: tb } }, secondsToFlicks(5), { inPlace: true, proportion: 1 });
    if ("error" in r) throw new Error(r.error);
    expect(r.start).toBe(secondsToFlicks(5));
    expect(r.end).toBe(secondsToFlicks(6)); // two passes at double speed
    writeBaked(o, r.keys, r.start, r.end);
    const hips = (o as { poses: Record<string, { position: { keyframes: { v: number[] }[] } }> }).poses.Hips!.position.keyframes;
    for (const k of hips) expect(Math.abs(k.v[2]!)).toBeLessThan(0.05); // in place
  });
  it("eases into each repeat when a move doesn't end the way it began", () => {
    // The arm lifts 0 to 60 degrees and the hips sink 10 cm: repeating it must not snap back.
    const frames: SourceFrame[] = Array.from({ length: 21 }, (_v, i) => ({ rot: { LeftArm: quatFromAxisAngle([0, 0, 1], 3 * i) }, hips: [0, 1 - 0.005 * i, 0] }));
    const m = makeMove("m", "Lift", { bones, frames, fps: 20 }, undefined, "");
    const out = moveFrames(m, { speed: 1, size: 1, repeat: 3 }).frames;
    expect(out).toHaveLength(61);
    const arm = out.map((f) => angleZ(f.rot.LeftArm!));
    const steps = arm.slice(1).map((a, i) => Math.abs(a - arm[i]!));
    expect(Math.max(...steps)).toBeLessThan(3 * 4); // the move itself turns 3° a frame; a snap would be 57°
    expect(arm[20]).toBeCloseTo(60, 3); // the seam frame is where the first pass ended
    expect(arm[60]).toBeCloseTo(60, 3); // and each pass still ends on its own last pose
    const hy = out.map((f) => f.hips![1]);
    expect(Math.max(...hy.slice(1).map((h, i) => Math.abs(h - hy[i]!)))).toBeLessThan(0.02);
  });
});
