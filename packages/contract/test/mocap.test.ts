import { describe, expect, it } from "vitest";
import {
  checkRetarget, fillGaps, fixSwaps, mannequinLandmarks, mocapAngleError, mocapJoints, mocapRig, oneEuro, projectLandmarks,
  quatFromAxisAngle, quatMul, solveMocap, solveRoot, type MocapCamera, type PoseLandmarks, type PoseTrack, type Quat, type SourceFrame, type Vec3,
} from "../src";

const rig = mocapRig(1.8);
const deg = Math.PI / 180;
const rx = (a: number): Quat => quatFromAxisAngle([1, 0, 0], a * deg);
const rz = (a: number): Quat => quatFromAxisAngle([0, 0, 1], a * deg);
const hipsY = rig.P.get("Hips")![1];

/** A made-up take on the mannequin: arms down and swinging, legs walking (or standing still and waving). */
function take(kind: "walk" | "wave", n = 90): SourceFrame[] {
  return Array.from({ length: n }, (_v, t) => {
    const ph = (t / 30) * 2 * Math.PI;
    const rot: Record<string, Quat> = {};
    rot.LeftArm = quatMul(rz(-75), rx(kind === "walk" ? 20 * Math.sin(ph) : 0));
    rot.RightArm = kind === "walk" ? quatMul(rz(75), rx(-20 * Math.sin(ph))) : quatMul(rz(10 + 30 * Math.sin(ph)), rx(-40));
    rot.RightForeArm = kind === "wave" ? rx(-60) : rx(-15);
    rot.LeftForeArm = rx(-15);
    if (kind === "walk") {
      rot.LeftUpLeg = rx(-25 * Math.sin(ph)); rot.RightUpLeg = rx(25 * Math.sin(ph));
      rot.LeftLeg = rx(Math.max(0, 40 * Math.sin(ph + 1))); rot.RightLeg = rx(Math.max(0, -40 * Math.sin(ph + 1)));
    }
    return { rot, hips: [0, hipsY, kind === "walk" ? (t / 30) * 1.2 : 0] as Vec3 };
  });
}

function trackOf(frames: SourceFrame[], cam: MocapCamera): PoseTrack {
  return { version: 1, fps: 30, width: cam.width, height: cam.height, start: 0, model: "heavy", frames: frames.map((f, t) => ({ t: t / 30, poses: [projectLandmarks(mannequinLandmarks(rig, f), cam)] })) };
}

describe("motion capture solve", () => {
  const front: MocapCamera = { eye: [0.8, 1.1, 4], target: [0, 1, 0], fov: 70, width: 1280, height: 720 };
  const side: MocapCamera = { eye: [4, 1.1, 1.5], target: [0, 1, 1.5], fov: 70, width: 1280, height: 720 };

  it("puts perfect tracker points back on the mannequin within a few degrees", () => {
    for (const [kind, cam] of [["wave", front], ["walk", side]] as const) {
      const truth = take(kind);
      const res = solveMocap(trackOf(truth, cam), { smoothing: 0.3 });
      if ("error" in res) throw new Error(res.error);
      const e = mocapAngleError(mocapJoints(rig.bones, truth), mocapJoints(res.bones, res.frames));
      expect(e.median).toBeLessThan(5);
    }
  });

  it("finds planted feet when standing and keeps them still", () => {
    const res = solveMocap(trackOf(take("wave"), front));
    if ("error" in res) throw new Error(res.error);
    expect(res.plants.some((p) => p.side === "L" && p.end - p.start > 60)).toBe(true);
    expect(res.plants.some((p) => p.side === "R" && p.end - p.start > 60)).toBe(true);
    expect(checkRetarget({ bones: res.bones }, res.clip).footSlide.max).toBeLessThanOrEqual(0.02);
  });

  it("trims to a range and reports how sure the tracker was", () => {
    const res = solveMocap(trackOf(take("wave"), front), { range: [10, 49] });
    if ("error" in res) throw new Error(res.error);
    expect(res.frames.length).toBe(40);
    expect(res.range[0]).toBe(10);
    expect(res.confidence.found.every(Boolean)).toBe(true);
  });

  it("says plainly when no one is in the video", () => {
    const empty: PoseTrack = { version: 1, fps: 30, width: 1280, height: 720, start: 0, model: "heavy", frames: Array.from({ length: 10 }, (_v, t) => ({ t: t / 30, poses: [] })) };
    const res = solveMocap(empty);
    expect("error" in res && res.error.length > 0).toBe(true);
  });
});

describe("motion capture clean-up", () => {
  it("One Euro filter keeps a still value still and calms noise", () => {
    expect(oneEuro(new Array(30).fill(2), 30, 1, 0.1).every((v) => Math.abs(v - 2) < 1e-9)).toBe(true);
    let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
    const noisy = Array.from({ length: 300 }, () => rnd());
    const out = oneEuro(noisy, 30, 1, 0.01);
    const sd = (v: number[]) => Math.sqrt(v.reduce((s, x) => s + x * x, 0) / v.length);
    expect(sd(out.slice(30))).toBeLessThan(sd(noisy) * 0.6);
  });

  it("fills short gaps with straight lines and holds the nearest value over long ones", () => {
    const v = [0, 1, NaN, NaN, 4, 5, NaN, NaN, NaN, NaN, NaN, NaN, 12];
    const ok = v.map(Number.isFinite);
    const out = fillGaps(v, ok, 3);
    expect(out[2]).toBeCloseTo(2); expect(out[3]).toBeCloseTo(3);
    expect(out[7]).toBe(5); expect(out[11]).toBe(12);
  });

  it("undoes left/right leg mix-ups", () => {
    const cam: MocapCamera = { eye: [4, 1.1, 1.5], target: [0, 1, 1.5], fov: 70, width: 1280, height: 720 };
    const truth = trackOf(take("walk"), cam).frames.map((f) => f.poses[0]!);
    const mixed: PoseLandmarks[] = truth.map((p, t) => {
      if (t < 40 || t > 45) return p;
      const q = { world: [...p.world], image: [...p.image], vis: [...p.vis] };
      for (const [l, r] of [[25, 26], [27, 28], [29, 30], [31, 32]] as const) for (const k of ["world", "image"] as const) for (let c = 0; c < 3; c++) { q[k][l * 3 + c] = p[k][r * 3 + c]!; q[k][r * 3 + c] = p[k][l * 3 + c]!; }
      return q;
    });
    const fixed = fixSwaps(mixed);
    for (let t = 38; t < 48; t++) expect(fixed[t]!.image[25 * 3]).toBeCloseTo(truth[t]!.image[25 * 3]!, 6);
  });

  it("finds where the person stands from the picture", () => {
    const cam: MocapCamera = { eye: [0, 1.1, 4], target: [0, 1, 0], fov: 70, width: 1280, height: 720 };
    const p = projectLandmarks(mannequinLandmarks(rig, take("wave", 1)[0]!), cam);
    const world = Array.from({ length: 33 }, (_v, i) => [p.world[i * 3]!, p.world[i * 3 + 1]!, p.world[i * 3 + 2]!] as Vec3);
    const hipC: Vec3 = world[23]!.map((v, k) => (v + world[24]![k]!) / 2) as Vec3;
    const T = solveRoot(world.map((v) => v.map((x, k) => x - hipC[k]!) as Vec3), p.image, p.vis, 1280 / 720, 70);
    expect(T).not.toBeNull();
    // The hips are about 4 m in front of the camera.
    expect(T![2]).toBeGreaterThan(3.6); expect(T![2]).toBeLessThan(4.4);
  });
});
