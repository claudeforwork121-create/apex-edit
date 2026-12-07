import { describe, expect, it } from "vitest";
import { evaluate } from "@apex/contract";
import { applyTalkMotion, talkBones } from "../src/renderer/model/posing";

const F = 705_600_000, BPS = 100;
const model = (): any => ({ id: "m", kind: "model", poses: {}, morphs: {} });
/** Two "phrases" of syllable bumps with silence around them. */
function envelope(): Float32Array {
  const e = new Float32Array(600);
  const bump = (at: number, h: number) => { for (let i = -8; i <= 12; i++) e[at + i] = Math.max(e[at + i]!, h * Math.max(0, 1 - Math.abs(i) / 12)); };
  [60, 80, 100, 120].forEach((a, i) => bump(a, i === 1 ? 0.9 : 0.4));
  [250, 270, 290, 310, 330, 350].forEach((a, i) => bump(a, i % 3 === 0 ? 0.95 : 0.35));
  return e;
}

describe("talk motion for faceless characters", () => {
  it("finds head, neck and chest on common rigs", () => {
    expect(talkBones(["mixamorig:Hips", "mixamorig:Spine2", "mixamorig:Neck", "mixamorig:Head", "mixamorig:HeadTop_End"])).toEqual({ head: "mixamorig:Head", neck: "mixamorig:Neck", chest: "mixamorig:Spine2" });
    expect(talkBones(["J_Bip_C_Head", "J_Bip_C_Neck", "J_Bip_C_UpperChest"])?.head).toBe("J_Bip_C_Head");
    expect(talkBones(["root", "pelvis"])).toBeNull();
  });

  it("nods during speech, rests before and after, and is repeatable", () => {
    const o = model(); const tb = { head: "Head", neck: "Neck", chest: "Chest" };
    const n = applyTalkMotion(o, tb, envelope(), BPS, (i) => Math.round((i / BPS) * F), 42);
    expect(n).toBeGreaterThan(20);
    const head = (s: number) => evaluate(o.poses.Head.rotation, Math.round(s * F)) as number[];
    expect(Math.hypot(...head(0.2))).toBeLessThan(0.05);
    expect(Math.hypot(...head(5.5))).toBeLessThan(0.05);
    let peak = 0; for (let s = 0.5; s < 4; s += 0.02) peak = Math.max(peak, head(s)[0]!);
    expect(peak).toBeGreaterThan(2); expect(peak).toBeLessThan(15);
    const o2 = model(); applyTalkMotion(o2, tb, envelope(), BPS, (i) => Math.round((i / BPS) * F), 42);
    expect(JSON.stringify(o2.poses.Head.rotation.keyframes.map((k: any) => k.v))).toBe(JSON.stringify(o.poses.Head.rotation.keyframes.map((k: any) => k.v)));
  });
});

import { coveringByName } from "@apex/contract";
describe("face coverings", () => {
  it("classifies hard gear as rigid and fabric as soft", () => {
    for (const n of ["Helmet", "MK_Helmet_LOD0", "Visor_Glass", "GasMask", "Respirator", "faceplate", "Armor_Chest"]) expect(coveringByName(n), n).toBe("rigid");
    for (const n of ["Balaclava", "ski_mask", "Shemagh", "NeckGaiter", "Scarf_01", "Beard"]) expect(coveringByName(n), n).toBe("soft");
    expect(coveringByName("Body")).toBeNull(); expect(coveringByName("Eye_L")).toBeNull();
  });
});
