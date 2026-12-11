import { describe, expect, it } from "vitest";
import { buildMannequin, mapRig, secondsToFlicks, type MediaAsset, type ModelObject } from "@apex/contract";
import { copyMotion, copySources, pairRows, poseKeySpan, prepareSource, setPair, sourceFrames, writeBaked } from "../src/renderer/model/copy-motion";

const v = (x: number, y: number, z: number) => ({ value: [x, y, z] as [number, number, number] });
const model = (id: string, mediaId: string): ModelObject => ({ id, kind: "model", name: id, mediaId, poses: {}, morphs: {}, materials: [], castShadow: true, receiveShadow: true, transform: { position: v(0, 0, 0), rotation: v(0, 0, 0), scale: v(1, 1, 1) } } as unknown as ModelObject);
const asset = (id: string, height: number): MediaAsset => {
  const m = buildMannequin({ height });
  return { id, name: `Figure ${height}`, kind: "model3d", path: "", sizeBytes: 0, duration: 0, importedAt: "", model: { format: "glb", meshCount: 1, triangleCount: 1, materialCount: 1, bounds: { min: [0, 0, 0], max: [1, 1, 1] }, animations: [], hasSkeleton: true, bones: m.bones as never, parts: [] } } as unknown as MediaAsset;
};
const key = (t: number, x: number, y: number, z: number) => ({ id: `k${t}`, t: secondsToFlicks(t), v: [x, y, z] as [number, number, number], interp: "linear" as const });

/** A figure that lowers its left arm and walks forward over two seconds. */
function source() {
  const a = asset("src", 1.8); const o = model("a", "src");
  o.poses.LeftArm = { position: v(0, 0, 0), rotation: { value: [0, 0, 0], keyframes: [key(0, 0, 0, 0), key(2, 0, 0, -70)] }, scale: v(1, 1, 1) } as never;
  o.poses.Hips = { position: { value: [0, 0, 0], keyframes: [key(0, 0, 0, 0), key(2, 0, 0, 1)] }, rotation: v(0, 0, 0), scale: v(1, 1, 1) } as never;
  return { a, o };
}
const opts = { from: 0, to: 2, parts: { body: true, hands: true, face: true }, offset: 0, inPlace: false, proportion: 1 };

describe("copy motion between characters", () => {
  it("reads keyed poses as frames on the file's rest", () => {
    const { a, o } = source();
    expect(poseKeySpan(o)).toEqual([0, secondsToFlicks(2)]);
    const f = sourceFrames(o, a.model!.bones as never, null, { start: 0, fps: 10 }, 21);
    expect(f).toHaveLength(21);
    const q = f[20]!.rot.LeftArm!; // -70° about Z
    expect(Math.abs((2 * Math.atan2(q[2], q[3]) * 180) / Math.PI + 70)).toBeLessThan(0.01);
    expect(f[20]!.hips![2] - f[0]!.hips![2]).toBeCloseTo(1, 5);
  });

  it("bakes a pose-keyed source onto a shorter figure as editable keys", () => {
    const { a, o } = source();
    const b = asset("dst", 1.6); const t = model("b", "dst");
    const src = prepareSource(o, a, { bones: a.model!.bones as never }, 30);
    if ("error" in src) throw new Error(src.error);
    expect(src.seconds).toBeCloseTo(2, 5);
    const r = copyMotion({ source: { obj: o, asset: a, motion: { bones: a.model!.bones as never } }, target: { obj: t, asset: b, motion: { bones: b.model!.bones as never } }, frames: src.frames, timing: src.timing, opts });
    if ("error" in r) throw new Error(r.error);
    expect(r.start).toBe(0);
    expect(r.end).toBe(secondsToFlicks(2));
    expect(r.bones).toBeGreaterThan(10);
    writeBaked(t, r.keys, r.start, r.end);
    const arm = t.poses.LeftArm!.rotation.keyframes!;
    expect(arm.length).toBeGreaterThanOrEqual(2);
    const last = arm[arm.length - 1]!;
    expect(last.t).toBe(secondsToFlicks(2));
    // Same build, so the arm comes down by about the same angle.
    expect(Math.hypot(last.v[0], last.v[1], last.v[2] + 70)).toBeLessThan(8);
    // The walk is scaled to the shorter legs.
    const hips = t.poses.Hips!.position.keyframes!;
    const dz = hips[hips.length - 1]!.v[2] - hips[0]!.v[2];
    expect(dz).toBeGreaterThan(0.8); expect(dz).toBeLessThan(0.95);
  });

  it("lands keys at the offset and only over the range, keeping other keys", () => {
    const { a, o } = source();
    const b = asset("dst", 1.8); const t = model("b", "dst");
    t.poses.LeftArm = { position: v(0, 0, 0), rotation: { value: [0, 0, 0], keyframes: [key(0.5, 10, 0, 0), key(9, 20, 0, 0)] }, scale: v(1, 1, 1) } as never;
    const src = prepareSource(o, a, { bones: a.model!.bones as never }, 30);
    if ("error" in src) throw new Error(src.error);
    const r = copyMotion({ source: { obj: o, asset: a, motion: { bones: a.model!.bones as never } }, target: { obj: t, asset: b, motion: { bones: b.model!.bones as never } }, frames: src.frames, timing: src.timing, opts: { ...opts, from: 1, to: 2, offset: 3, inPlace: true } });
    if ("error" in r) throw new Error(r.error);
    expect(r.start).toBe(secondsToFlicks(4));
    expect(r.end).toBe(secondsToFlicks(5));
    writeBaked(t, r.keys, r.start, r.end);
    const ks = t.poses.LeftArm!.rotation.keyframes!.map((k) => k.t);
    expect(ks).toContain(secondsToFlicks(0.5)); expect(ks).toContain(secondsToFlicks(9));
    expect(Math.min(...ks.filter((x) => x > secondsToFlicks(1)))).toBe(secondsToFlicks(4));
    // In place: the hips don't travel.
    const hips = t.poses.Hips?.position.keyframes ?? [];
    for (const k of hips) expect(Math.abs(k.v[2])).toBeLessThan(0.05);
  });

  it("says what's wrong instead of copying", () => {
    const a = asset("src", 1.8); const o = model("a", "src");
    const r = prepareSource(o, a, { bones: a.model!.bones as never }, 30);
    expect("error" in r && r.error).toMatch(/no motion to copy/);
    const { a: sa, o: so } = source();
    const bones = (sa.model!.bones as { name: string }[]).filter((x) => !/LeftLeg|LeftFoot|LeftToe/.test(x.name));
    const src = prepareSource(so, sa, { bones: sa.model!.bones as never }, 30);
    if ("error" in src) throw new Error(src.error);
    const b = { ...asset("dst", 1.8), name: "Robot" } as MediaAsset; b.model!.bones = bones as never;
    const res = copyMotion({ source: { obj: so, asset: sa, motion: { bones: sa.model!.bones as never } }, target: { obj: model("b", "dst"), asset: b, motion: { bones: bones as never } }, frames: src.frames, timing: src.timing, opts });
    expect("error" in res && res.error).toMatch(/^Robot can't be matched: no bone found for the left shin/);
  });

  it("lists the scene's other rigged models and keeps only changed pairings", () => {
    const a = asset("src", 1.8); const b = asset("dst", 1.6);
    const scene = { objects: [model("a", "src"), model("b", "dst"), { ...model("c", "none") }] } as never;
    expect(copySources(scene, [a, b], "b").map((o) => o.id)).toEqual(["a"]);
    const auto = mapRig(a.model!.bones as never);
    const rows = pairRows(auto, mapRig(b.model!.bones as never));
    expect(rows.find((r) => r.role === "upperArmL")).toMatchObject({ source: "LeftArm", target: "LeftArm", required: true });
    let m = setPair(undefined, auto, "upperArmL", "LeftShoulder");
    expect(m).toEqual({ upperArmL: "LeftShoulder" });
    m = setPair(m, auto, "upperArmL", "LeftArm");
    expect(m).toEqual({});
    expect(setPair(m, auto, "jaw", null)).toEqual({});
  });
});
