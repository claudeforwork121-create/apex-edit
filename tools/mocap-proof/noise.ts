/** Tracker picture error per point (in torso lengths) on the proof clips, for the depth model's training noise. */
import * as fs from "node:fs";
import * as path from "node:path";
import { mannequinLandmarks, projectLandmarks, type PoseTrack } from "@apex/contract";
import { truthFromBvh } from "./truth";
const [clipDir, tracks] = process.argv.slice(2) as [string, string];
const res: number[][] = Array.from({ length: 33 }, () => []); const lag: number[][] = Array.from({ length: 33 }, () => []);
for (const f of fs.readdirSync(clipDir).filter((x) => x.endsWith(".bvh")).sort()) {
  const T = truthFromBvh(path.join(clipDir, f), { maxFrames: 600 }); const tr: PoseTrack = JSON.parse(fs.readFileSync(path.join(tracks, `${T.name}.json`), "utf8"));
  const asp = T.camera.width / T.camera.height; let prev: number[] | null = null;
  tr.frames.forEach((fr, t) => {
    const p = fr.poses[0]; if (!p) { prev = null; return; } const q = projectLandmarks(mannequinLandmarks(T.rig, T.frames[t]!), T.camera);
    const X = (im: number[], j: number) => [im[j * 3]! * asp, im[j * 3 + 1]!];
    const hc = (im: number[]) => [(X(im, 23)[0]! + X(im, 24)[0]!) / 2, (X(im, 23)[1]! + X(im, 24)[1]!) / 2], sc = (im: number[]) => [(X(im, 11)[0]! + X(im, 12)[0]!) / 2, (X(im, 11)[1]! + X(im, 12)[1]!) / 2];
    const torso = Math.hypot(hc(q.image)[0]! - sc(q.image)[0]!, hc(q.image)[1]! - sc(q.image)[1]!);
    const cur: number[] = [];
    for (let j = 0; j < 33; j++) { const dx = (X(p.image, j)[0]! - X(q.image, j)[0]!) / torso, dy = (X(p.image, j)[1]! - X(q.image, j)[1]!) / torso; res[j]!.push(dx, dy); cur.push(dx, dy); if (prev) lag[j]!.push(dx * prev[j * 2]! + dy * prev[j * 2 + 1]!); }
    prev = cur;
  });
}
const rms = (v: number[]) => Math.sqrt(v.reduce((a, b) => a + b * b, 0) / v.length);
const out = res.map((v, j) => { const r = rms(v); const corr = lag[j]!.reduce((a, b) => a + b, 0) / lag[j]!.length / (r * r); return [+r.toFixed(4), +corr.toFixed(2)]; });
console.log(JSON.stringify(out));
