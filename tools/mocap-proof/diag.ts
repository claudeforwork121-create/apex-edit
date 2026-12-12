/**
 * Where does the error come from? Solves each cached track four ways:
 * as tracked; perfect points (solver floor); perfect picture + tracked 3D; tracked picture + perfect 3D.
 *   node diag.mjs --clips DIR --tracks DIR [--opts JSON] [--only 02_01]
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { parseDepthModel, MOCAP_CHECK_BONES, mannequinLandmarks, mocapAngleError, mocapJointAngleError, mocapJoints, projectLandmarks, solveMocap, type MocapOptions, type PoseTrack } from "@apex/contract";
import { truthFromBvh } from "./truth";

const args = process.argv.slice(2); const get = (k: string) => args.flatMap((a, i) => (a === k ? [args[i + 1]!] : []));
const clipDir = get("--clips")[0]!, tracks = get("--tracks")[0]!, only = get("--only"); const opts: MocapOptions = JSON.parse(get("--opts")[0] ?? "{}");
if (get("--depth").length) opts.depthModel = get("--depth").map((f) => parseDepthModel(fs.readFileSync(f)));
const modes = (get("--modes")[0] ?? "tracked,perfect,img,world").split(",");
const med = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] ?? NaN;
const acc: Record<string, { j: number[]; d: number[]; bone: Record<string, number[]> }> = {};
for (const f of fs.readdirSync(clipDir).filter((x) => x.endsWith(".bvh") && (!only.length || only.some((o) => x.startsWith(o)))).sort()) {
  const T = truthFromBvh(path.join(clipDir, f), { maxFrames: 600, ...(get("--width")[0] ? { width: Number(get("--width")[0]), height: Number(get("--height")[0]) } : {}) });
  const tr: PoseTrack = JSON.parse(fs.readFileSync(path.join(tracks, `${T.name}.json`), "utf8"));
  const perfect = T.frames.map((fr) => projectLandmarks(mannequinLandmarks(T.rig, fr), T.camera));
  const line: string[] = [T.name.padEnd(7)];
  for (const m of modes) {
    const t2: PoseTrack = { ...tr, frames: tr.frames.map((fr, i) => {
      const p = fr.poses[0]; const q = perfect[i]!;
      if (m === "tracked" || !p) return fr;
      if (m === "perfect") return { ...fr, poses: [q] };
      if (m === "img") return { ...fr, poses: [{ ...p, image: q.image }] };
      return { ...fr, poses: [{ ...p, world: q.world }] };
    }) };
    const res = solveMocap(t2, opts); if ("error" in res) { line.push(`${m}: ${res.error}`); continue; }
    const S = mocapJoints(res.bones, res.frames); const e = mocapJointAngleError(T.joints, S), ed = mocapAngleError(T.joints, S);
    const a = (acc[m] ??= { j: [], d: [], bone: {} }); a.j.push(...e.all); a.d.push(...ed.all);
    ed.all.forEach((v, k) => (a.bone[MOCAP_CHECK_BONES[k % MOCAP_CHECK_BONES.length]![0]] ??= []).push(v));
    line.push(`${m} ${e.median.toFixed(1)}/${ed.median.toFixed(1)}`);
  }
  console.log(line.join("  "));
}
for (const [m, a] of Object.entries(acc)) console.log(`${m.padEnd(8)} joint ${med(a.j).toFixed(1)}° dir ${med(a.d).toFixed(1)}° | ${Object.entries(a.bone).map(([k, v]) => `${k} ${med(v).toFixed(0)}`).join(", ")}`);
