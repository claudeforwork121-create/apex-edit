/**
 * Training data for the depth model: each CMU clip copied onto the mannequin, and the tracker's
 * 33 points per frame in mannequin space (metres, Y up). Writes <name>.f32 (frames × 33 × 3).
 *   node export.mjs --clips DIR --out DIR [--max 900]
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { mannequinLandmarks } from "@apex/contract";
import { truthFromBvh } from "./truth";

const args = process.argv.slice(2); const get = (k: string) => args.flatMap((a, i) => (a === k ? [args[i + 1]!] : []));
const clipDir = get("--clips")[0]!, out = get("--out")[0]!, max = Number(get("--max")[0] ?? 900);
fs.mkdirSync(out, { recursive: true });
let n = 0, frames = 0;
for (const f of fs.readdirSync(clipDir).filter((x) => x.endsWith(".bvh")).sort()) {
  const dst = path.join(out, f.replace(/\.bvh$/, ".f32")); if (fs.existsSync(dst)) continue;
  try {
    const T = truthFromBvh(path.join(clipDir, f), { maxFrames: max });
    const buf = new Float32Array(T.frames.length * 99);
    T.frames.forEach((fr, t) => mannequinLandmarks(T.rig, fr).forEach((p, j) => buf.set(p, t * 99 + j * 3)));
    fs.writeFileSync(dst, Buffer.from(buf.buffer)); n++; frames += T.frames.length;
  } catch (e) { console.log(f, String(e).slice(0, 120)); }
}
console.log(`${n} clips, ${frames} frames`);
