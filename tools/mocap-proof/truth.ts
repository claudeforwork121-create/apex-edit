/**
 * Ground truth for the motion capture proof run: a CMU recording copied onto the mannequin (the
 * stage 0 retarget, with joint limits), and a fixed camera placed the way someone would film it.
 */
import { cameraBasis, mocapJoints, mocapRig, retargetClip, type MocapCamera, type MocapRig, type SourceFrame, type Vec3 } from "@apex/contract";
import { loadBvh } from "../retarget-proof/run";

export interface Truth { name: string; rig: MocapRig; frames: SourceFrame[]; joints: Map<string, Vec3>[]; camera: MocapCamera; travel: number }

export function truthFromBvh(file: string, opts: { width?: number; height?: number; fov?: number; maxFrames?: number } = {}): Truth {
  const clip = loadBvh(file);
  const rig = mocapRig();
  const r = retargetClip({ bones: clip.bones, frames: clip.frames }, { bones: rig.bones }, { fps: 30, faceForward: true });
  if ("error" in r) throw new Error(`${clip.name}: ${r.error}`);
  let frames: SourceFrame[] = r.rot.map((rot, t) => { const o: SourceFrame = { rot: {}, hips: r.hipsPos[t]! }; r.bones.forEach((b, i) => { o.rot[b] = rot[i]!; }); return o; });
  if (opts.maxFrames) frames = frames.slice(0, opts.maxFrames);
  const joints = mocapJoints(rig.bones, frames);
  // Path of the hips on the floor: its main direction and length.
  const hx = frames.map((f) => f.hips![0]), hz = frames.map((f) => f.hips![2]);
  const mx = hx.reduce((a, b) => a + b, 0) / hx.length, mz = hz.reduce((a, b) => a + b, 0) / hz.length;
  let sxx = 0, szz = 0, sxz = 0; for (let i = 0; i < hx.length; i++) { const dx = hx[i]! - mx, dz = hz[i]! - mz; sxx += dx * dx; szz += dz * dz; sxz += dx * dz; }
  const ang = 0.5 * Math.atan2(2 * sxz, sxx - szz); const dir: Vec3 = [Math.cos(ang), 0, Math.sin(ang)];
  const proj = hx.map((x, i) => (x - mx) * dir[0] + (hz[i]! - mz) * dir[2]);
  const travel = Math.max(...proj) - Math.min(...proj);
  const width = opts.width ?? 1280, height = opts.height ?? 720, fov = opts.fov ?? 70;
  const tanH = Math.tan((fov * Math.PI) / 360), tanV = (tanH * height) / width;
  // Off to the side of the path when the take travels, else in front of where they face at the start.
  let side: Vec3 = travel > 1.2 ? [-dir[2], 0, dir[0]] : [0, 0, 1];
  // Keep the camera on the side they mostly face.
  const fwd0: Vec3 = [0, 0, 1]; if (side[0] * fwd0[0] + side[2] * fwd0[2] < 0) side = [-side[0], 0, -side[2]];
  // Every joint's spread across the take, measured along the camera's sideways axis and up.
  const across: Vec3 = [side[2], 0, -side[0]];
  let lo = Infinity, hi = -Infinity, top = 0;
  for (const J of joints) for (const p of J.values()) { const a = (p[0] - mx) * across[0] + (p[2] - mz) * across[2]; lo = Math.min(lo, a); hi = Math.max(hi, a); top = Math.max(top, p[1]); }
  const half = Math.max(Math.abs(lo), Math.abs(hi)) + 0.35;
  const dist = Math.max(half / tanH, (top / 2 + 0.35) / tanV, 2.5) + 0.6;
  const eye: Vec3 = [mx + side[0] * dist, 1.1, mz + side[2] * dist];
  const camera: MocapCamera = { eye, target: [mx, top / 2, mz], fov, width, height };
  void cameraBasis;
  return { name: clip.name, rig, frames, joints, camera, travel };
}
