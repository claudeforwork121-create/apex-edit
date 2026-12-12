/** Solve check without video: perfect (or noisy) tracker points from the ground truth, through the solve. */
import * as fs from "node:fs";
import * as path from "node:path";
import { cameraBasis, mannequinLandmarks, mocapAngleError, mocapJoints, projectLandmarks, solveMocap, type PoseTrack } from "@apex/contract";
import { truthFromBvh } from "./truth";

const args = process.argv.slice(2); const get = (k: string) => args.flatMap((a, i) => (a === k ? [args[i + 1]!] : []));
const dir = get("--clips")[0]!; const noise = Number(get("--noise")[0] ?? 0); const only = get("--only");
let seed = 1; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".bvh") && (!only.length || only.some((o) => f.startsWith(o)))).sort()) {
  const T = truthFromBvh(path.join(dir, f));
  const track: PoseTrack = { version: 1, fps: 30, width: 1280, height: 720, start: 0, model: "heavy", frames: T.frames.map((fr, t) => {
    const p = projectLandmarks(mannequinLandmarks(T.rig, fr), T.camera);
    if (noise) { p.world = p.world.map((v, i) => v + rnd() * noise * (i % 3 === 2 ? 3 : 1)); p.image = p.image.map((v) => v + rnd() * noise * 0.1); }
    return { t: t / 30, poses: [p] };
  }) };
  const res = solveMocap(track, { smoothing: Number(get("--smooth")[0] ?? 0.5), lockFeet: get("--nofeet").length ? false : true, limits: get("--nolimits").length ? false : true });
  if ("error" in res) { console.log(f, res.error); continue; }
  const e = mocapAngleError(T.joints, mocapJoints(res.bones, res.frames));
  const worst = Object.entries(e.perBone).sort((a, b) => b[1].median - a[1].median).slice(0, 3).map(([k, v]) => `${k} ${v.median.toFixed(1)}`).join(", ");
  const [r0,d0,f0]=cameraBasis(T.camera); const truePitch=Math.asin(-f0[1])*180/Math.PI;
  console.log(`${T.name.padEnd(8)} cam ${truePitch.toFixed(1)}° median ${e.median.toFixed(1)}° p90 ${e.p90.toFixed(1)}°  worst: ${worst}  plants ${res.plants.length} level ${res.level} tilt ${res.tilt.toFixed(1)} scale ${res.scale.toFixed(2)} ${res.warnings.join(" ")}`);
}
