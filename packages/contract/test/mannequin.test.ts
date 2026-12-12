import { describe, expect, it } from "vitest";
import { buildMannequin, mannequinKey, mannequinParams, parseMannequinKey, mapRig, retargetClip, type Quat } from "../src";

const extent = (pos: number[], axis: number) => { let lo = Infinity, hi = -Infinity; for (let i = axis; i < pos.length; i += 3) { lo = Math.min(lo, pos[i]!); hi = Math.max(hi, pos[i]!); } return [lo, hi] as const; };

describe("mannequin", () => {
  it("maps every retarget role, fingers and jaw-free face included", () => {
    const m = buildMannequin();
    const r = mapRig(m.bones);
    expect(r.missing).toEqual([]);
    expect(Object.keys(r.roles).length).toBeGreaterThan(40);
    expect(m.bones.filter((b) => /^LeftHand(Thumb|Index|Middle|Ring|Pinky)[1-4]$/.test(b.name))).toHaveLength(20);
    expect(m.bones.filter((b) => /^RightHand(Thumb|Index|Middle|Ring|Pinky)[1-4]$/.test(b.name))).toHaveLength(20);
  });
  it("parents come before children and rest rotations are identity", () => {
    const m = buildMannequin(); const seen = new Set<string>();
    for (const b of m.bones) { if (b.parent) expect(seen.has(b.parent)).toBe(true); seen.add(b.name); expect(b.rot).toEqual([0, 0, 0, 1]); }
  });
  it("is as tall as asked, stands on the floor and faces +Z", () => {
    for (const h of [1.5, 1.8, 2.1]) {
      const m = buildMannequin({ height: h });
      const [lo, hi] = extent(m.positions, 1);
      expect(lo).toBeGreaterThan(-0.01); expect(lo).toBeLessThan(0.01);
      expect(hi).toBeGreaterThan(h * 0.99); expect(hi).toBeLessThan(h * 1.01);
      const toe = extent(m.positions, 2)[1]; expect(toe).toBeGreaterThan(0.1 * h);
    }
  });
  it("arm span is about the height", () => {
    const m = buildMannequin(); const [lo, hi] = extent(m.positions, 0);
    expect(hi - lo).toBeGreaterThan(1.7); expect(hi - lo).toBeLessThan(1.9);
  });
  it("build widens the body", () => {
    const slim = buildMannequin({ build: 0 }), broad = buildMannequin({ build: 1 });
    const w = (m: ReturnType<typeof buildMannequin>) => { const bi = m.bones.findIndex((b) => b.name === "Spine2"); let hi = 0; for (let i = 0; i < m.positions.length / 3; i++) if (m.skinIndex[i * 4] === bi) hi = Math.max(hi, Math.abs(m.positions[i * 3]!)); return hi; };
    expect(w(broad)).toBeGreaterThan(w(slim) * 1.15);
  });
  it("every vertex follows exactly one bone", () => {
    const m = buildMannequin(); const n = m.positions.length / 3;
    expect(m.skinIndex).toHaveLength(n * 4); expect(m.skinWeight).toHaveLength(n * 4);
    for (let i = 0; i < n; i++) { expect(m.skinWeight[i * 4]).toBe(1); expect(m.skinWeight[i * 4 + 1]! + m.skinWeight[i * 4 + 2]! + m.skinWeight[i * 4 + 3]!).toBe(0); expect(m.skinIndex[i * 4]).toBeLessThan(m.bones.length); }
    for (const k of m.indices) expect(k).toBeLessThan(n);
    expect(m.groups.reduce((s, g) => s + g.count, 0)).toBe(m.indices.length);
  });
  it("has jaw and blink shapes that move only the face", () => {
    const m = buildMannequin(); const n = m.positions.length / 3;
    for (const s of m.morphs) {
      expect(s.deltas).toHaveLength(n * 3);
      let moved = 0; for (let i = 0; i < n; i++) if (Math.hypot(s.deltas[i * 3]!, s.deltas[i * 3 + 1]!, s.deltas[i * 3 + 2]!) > 1e-4) { moved++; expect(m.positions[i * 3 + 1]!).toBeGreaterThan(0.85 * 1.8); }
      expect(moved).toBeGreaterThan(10);
    }
    expect(m.morphs.map((s) => s.name)).toEqual(["jawOpen", "eyeBlinkLeft", "eyeBlinkRight"]);
  });
  it("clamps and round-trips parameters through the file key", () => {
    expect(mannequinParams({ height: 3, build: -1 })).toEqual({ height: 2.1, build: 0 });
    expect(mannequinKey({ height: 1.72, build: 0.3 })).toBe("h172-b30");
    expect(parseMannequinKey("Built-in props/mannequin-h172-b30-v1.glb")).toEqual({ height: 1.72, build: 0.3 });
    expect(parseMannequinKey("chair.glb")).toBeNull();
  });
  it("copies motion onto itself at another height", () => {
    const a = buildMannequin({ height: 1.8 }), b = buildMannequin({ height: 1.55 });
    const q = (deg: number): Quat => [Math.sin((deg * Math.PI) / 360), 0, 0, Math.cos((deg * Math.PI) / 360)];
    const frames = [0, 1, 2].map((i) => ({ rot: { LeftUpLeg: q(-20 * i), LeftLeg: q(30 * i) } }));
    const r = retargetClip({ bones: a.bones, frames }, { bones: b.bones }, { fps: 30 });
    expect("error" in r).toBe(false);
  });
});
