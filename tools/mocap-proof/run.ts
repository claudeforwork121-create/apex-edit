/**
 * Motion capture proof run (stage 1). For each CMU recording: copy it onto the mannequin (the
 * ground truth), film it with a fixed camera in a plain room (software render, 1280×720, the size
 * the app tracks at), track the frames with MediaPipe's pose landmarker (the same pinned model, in
 * Python on the CPU since this machine has no browser), solve back onto the mannequin, then compare
 * with the truth and copy the result onto every test rig with the stage 0 checks.
 *
 *   node mocap-proof.js --clips DIR --model heavy.task --python PY --rig name=file … --out DIR [--tracks DIR] [--only 02_01] [--max 600]
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn } from "node:child_process";
import * as readline from "node:readline";
import { parseDepthModel, checkRetarget, mapRig, MOCAP_CHECK_BONES, mocapAngleError, mocapJointAngleError, mocapJoints, POSE_CONNECTIONS, projectLandmarks, mannequinLandmarks, retargetClip, solveMocap, type MocapOptions, type PoseTrack, type Vec3 } from "@apex/contract";
import { Canvas, loadRig } from "../retarget-proof/run";
import { dressMannequin, Renderer } from "./render";
import { truthFromBvh, type Truth } from "./truth";

const ANGLE_DEG = 12, SLIDE_M = 0.02, LIMIT_DEG = 0.5;
const args = process.argv.slice(2); const get = (k: string) => args.flatMap((a, i) => (a === k ? [args[i + 1]!] : []));
const here = path.dirname(process.argv[1]!);

async function track(T: Truth, model: string, python: string, script: string, keep: (i: number, px: Uint8Array) => void): Promise<PoseTrack> {
  const R = new Renderer(T.camera); const m = dressMannequin();
  const py = spawn(python, ["-I", script, model, String(R.w), String(R.h), "30"], { stdio: ["pipe", "pipe", "inherit"] });
  const frames: PoseTrack["frames"] = []; let ms = 0;
  const done = new Promise<void>((res) => { readline.createInterface({ input: py.stdout }).on("line", (l) => { const j = JSON.parse(l); ms += j.ms; frames.push({ t: j.t, poses: j.poses }); }).on("close", () => res()); });
  for (let i = 0; i < T.frames.length; i++) {
    const px = R.render(m, T.frames[i]!); keep(i, px);
    if (!py.stdin.write(Buffer.from(px))) await new Promise((r) => py.stdin.once("drain", r));
  }
  py.stdin.end(); await done;
  return { version: 1, fps: 30, width: R.w, height: R.h, start: 0, model: path.basename(model).includes("heavy") ? "heavy" : "full", frames, speed: { fps: frames.length / (ms / 1000), device: "CPU (Python, this machine)", trackMs: ms / frames.length } };
}

let depthModel: ReturnType<typeof parseDepthModel> | undefined;

async function main() {
  const clipDir = get("--clips")[0]!, out = get("--out")[0] ?? "mocap-proof-out", model = get("--model")[0]!, python = get("--python")[0] ?? "python3";
  const tracks = get("--tracks")[0]; const only = get("--only"); const max = Number(get("--max")[0] ?? 600);
  const smoothing = get("--smoothing")[0];
  fs.mkdirSync(out, { recursive: true }); if (tracks) fs.mkdirSync(tracks, { recursive: true });
  const rigs = []; for (const r of get("--rig")) { const [name, file] = r.split("="); rigs.push(await loadRig(name!, file!)); }
  const files = fs.readdirSync(clipDir).filter((f) => f.endsWith(".bvh") && (!only.length || only.some((o) => f.startsWith(o)))).sort();
  const lines = ["# Motion capture proof run", "", `Each CMU recording is copied onto the mannequin (the truth), filmed by a fixed camera in a plain room at 1280×720, tracked with the pinned pose model, and solved back. Checks: median joint-angle error ≤ ${ANGLE_DEG}°, planted-foot slide ≤ ${SLIDE_M * 100} cm, no joint more than ${LIMIT_DEG}° past its limit beyond the captured motion itself, on every rig.`, ""];
  lines.push(`| Clip | Frames | Joint-angle error (median / 90th pct) | Limb direction (median) | Worst bones | Feet | ${rigs.map((r) => r.name).join(" | ")} |`, `|---|---|---|---|---|---|${rigs.map(() => "---").join("|")}|`);
  const all: number[] = []; const allDir: number[] = []; const byBone: Record<string, number[]> = {}; let fails = 0; let speed = { frames: 0, ms: 0 };
  const thumbs: { name: string; imgs: Uint8Array[]; T: Truth; solved: Map<string, Vec3>[]; track: PoseTrack; at: number[] }[] = [];
  for (const f of files) {
    const T = truthFromBvh(path.join(clipDir, f), { maxFrames: max, ...(get("--width")[0] ? { width: Number(get("--width")[0]), height: Number(get("--height")[0]) } : {}) });
    const cache = tracks ? path.join(tracks, `${T.name}.json`) : "";
    const at = [0.15, 0.4, 0.65, 0.9].map((x) => Math.floor((T.frames.length - 1) * x)); const imgs: Uint8Array[] = [];
    let tr: PoseTrack;
    if (cache && fs.existsSync(cache)) { tr = JSON.parse(fs.readFileSync(cache, "utf8")); const R = new Renderer(T.camera); const m = dressMannequin(); for (const i of at) imgs.push(Uint8Array.from(R.render(m, T.frames[i]!))); }
    else { tr = await track(T, model, python, path.join(here, "track.py"), (i, px) => { if (at.includes(i)) imgs.push(Uint8Array.from(px)); }); if (cache) fs.writeFileSync(cache, JSON.stringify(tr)); }
    speed.frames += tr.frames.length; speed.ms += (tr.speed?.trackMs ?? 0) * tr.frames.length;
    const opts: MocapOptions = { ...(get("--depth")[0] ? { depthModel: depthModel ??= parseDepthModel(fs.readFileSync(get("--depth")[0]!)) } : {}), ...JSON.parse(get("--opts")[0] ?? "{}"), ...(smoothing ? { smoothing: Number(smoothing) } : {}), ...(get("--nolift").length ? { lift: false } : {}) };
    const res = solveMocap(tr, opts);
    if ("error" in res) { lines.push(`| ${T.name} | ${T.frames.length} | **FAIL** ${res.error} | | | | ${rigs.map(() => "").join(" | ")} |`); fails++; console.log(T.name, res.error); continue; }
    const solved = mocapJoints(res.bones, res.frames);
    const e = mocapJointAngleError(T.joints, solved); all.push(...e.all); const ed = mocapAngleError(T.joints, solved); allDir.push(...ed.all); ed.all.forEach((v, k) => (byBone[MOCAP_CHECK_BONES[k % MOCAP_CHECK_BONES.length]![0]] ??= []).push(v));
    const worst = Object.entries(e.perBone).sort((a, b) => b[1].median - a[1].median).slice(0, 2).map(([k, v]) => `${k} ${v.median.toFixed(0)}°`).join(", ");
    const self = checkRetarget({ bones: res.bones }, res.clip);
    const okSlide = self.footSlide.max <= SLIDE_M;
    if (!okSlide) fails++;
    const cells: string[] = [];
    for (const rig of rigs) {
      const tgt = { bones: rig.bones, ...(rig.overrides ? { overrides: rig.overrides } : {}) };
      const r = retargetClip({ bones: res.bones, frames: res.frames }, tgt, { fps: 30, ...(rig.torso ? { torsoRadius: rig.torso } : {}) });
      if ("error" in r) { cells.push(`**FAIL** ${r.error}`); fails++; continue; }
      const base = retargetClip({ bones: res.bones, frames: res.frames }, tgt, { fps: 30, limits: false, contacts: false, clearance: false });
      const c = checkRetarget(tgt, r, { ...(rig.torso ? { torsoRadius: rig.torso } : {}), ...("error" in base ? {} : { baseline: base }) });
      const okL = c.limit.over <= LIMIT_DEG, okS = c.footSlide.max * rig.unit <= SLIDE_M;
      if (!okL || !okS) fails++;
      cells.push(okL && okS ? `pass (slide ${(c.footSlide.max * rig.unit * 100).toFixed(1)} cm)` : `**FAIL** ${!okL ? `limit ${c.limit.bone} +${c.limit.over.toFixed(1)}° ` : ""}${!okS ? `slide ${(c.footSlide.max * rig.unit * 100).toFixed(1)} cm` : ""}`);
    }
    const found = res.confidence.found.filter(Boolean).length / res.confidence.found.length;
    lines.push(`| ${T.name} | ${T.frames.length} | ${e.median <= ANGLE_DEG ? "" : "(over) "}${e.median.toFixed(1)}° / ${e.p90.toFixed(1)}° | ${ed.median.toFixed(1)}° | ${worst} | ${okSlide ? "" : "**FAIL** "}${res.plants.length} plants, slide ${(self.footSlide.max * 100).toFixed(1)} cm | ${cells.join(" | ")} |`);
    console.log(`${T.name.padEnd(7)} ${e.median.toFixed(1)}°/${e.p90.toFixed(1)}° dir ${ed.median.toFixed(1)}° ${worst} | found ${(found * 100).toFixed(0)}% level ${res.level} tilt ${res.tilt.toFixed(1)} scale ${res.scale.toFixed(2)} plants ${res.plants.length} slide ${(self.footSlide.max * 100).toFixed(1)}cm | ${cells.join(" | ")}`);
    thumbs.push({ name: T.name, imgs, T, solved, track: tr, at });
  }
  const s = [...all].sort((a, b) => a - b); const sd = [...allDir].sort((a, b) => a - b);
  const allMed = s[Math.floor(s.length / 2)] ?? 0; if (allMed > ANGLE_DEG) fails++;
  lines.push("", `All clips together: joint-angle error median ${allMed.toFixed(1)}°, 90th percentile ${s[Math.floor(s.length * 0.9)]?.toFixed(1)}° over ${s.length} bone-frames${allMed > ANGLE_DEG ? " (**FAIL**)" : ""}. Limb direction in the body's frame (stricter, every error up the chain counts again): median ${sd[Math.floor(sd.length / 2)]?.toFixed(1)}°.`);
  const medOf = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] ?? 0;
  lines.push("", `By bone, limb direction median over all clips: ${Object.entries(byBone).map(([k, v]) => `${k} ${medOf(v).toFixed(1)}°`).join(", ")}.`);
  console.log(Object.entries(byBone).map(([k, v]) => `${k} ${medOf(v).toFixed(1)}`).join(", "));
  lines.push("", "Joint-angle error is each bone's direction measured in its parent's frame (forearm in the upper arm's, shin in the thigh's, upper arm and thigh in the torso's). The pass check is the median over all clips; single clips over 12° are shown but don't fail on their own.");
  lines.push(`Tracking speed here (heavy model, CPU, 4 cores, Python): ${(speed.frames / (speed.ms / 1000)).toFixed(1)} frames a second. The app runs the same model in its own engine, on the GPU where the computer has one.`);
  lines.push("", "contact-sheet.png: per clip, four moments: the filmed frame with the tracked points, then the truth (grey) and the solve (blue) side by side, seen from the side.", "", fails ? `${fails} check(s) failed.` : "Every check passed.");
  fs.writeFileSync(path.join(out, "report.md"), lines.join("\n") + "\n");
  // Contact sheet.
  const tw = 320, th = 180, cw = tw + 140, rows = thumbs.length; const sheet = new Canvas(cw * 4, rows * (th + 6));
  thumbs.forEach((c, ri) => {
    c.imgs.forEach((img, k) => {
      const ox = k * cw, oy = ri * (th + 6); const W = c.T.camera.width, H = c.T.camera.height;
      for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) { const sx = Math.floor((x * W) / tw), sy = Math.floor((y * H) / th); const s0 = (sy * W + sx) * 3, d0 = ((oy + y) * sheet.w + ox + x) * 3; sheet.px[d0] = img[s0]!; sheet.px[d0 + 1] = img[s0 + 1]!; sheet.px[d0 + 2] = img[s0 + 2]!; }
      const p = c.track.frames[c.at[k]!]?.poses[0];
      if (p) for (const [a, b] of POSE_CONNECTIONS) if (p.vis[a]! > 0.3 && p.vis[b]! > 0.3) sheet.line(ox + p.image[a * 3]! * tw, oy + p.image[a * 3 + 1]! * th, ox + p.image[b * 3]! * tw, oy + p.image[b * 3 + 1]! * th, [230, 40, 40], 0);
      // Side views: truth and solve, each centred on its own hips.
      const draw = (J: Map<string, Vec3>, col: [number, number, number], cx: number) => {
        const h = J.get("Hips")!; const l = [J.get("LeftUpLeg")!, J.get("RightUpLeg")!]; const left = [l[0]![0] - l[1]![0], 0, l[0]![2] - l[1]![2]]; const ll = Math.hypot(left[0]!, left[2]!) || 1; const fwd = [-left[2]! / ll, 0, left[0]! / ll];
        const pr = (v: Vec3): [number, number] => [ox + cx + ((v[0] - h[0]) * fwd[0]! + (v[2] - h[2]) * fwd[2]!) * 80, oy + th - 6 - v[1] * 80];
        for (const b of c.T.rig.bones) if (b.parent && !/Hand.+\d|Eye|_End/.test(b.name)) { const a = pr(J.get(b.parent)!), z = pr(J.get(b.name)!); sheet.line(a[0], a[1], z[0], z[1], col, 0); }
      };
      draw(c.T.joints[c.at[k]!]!, [130, 130, 130], tw + 35); draw(c.solved[c.at[k]!]!, [40, 100, 200], tw + 105);
    });
  });
  fs.writeFileSync(path.join(out, "contact-sheet.png"), sheet.png());
  console.log(fails ? `${fails} failed` : "ALL PASS");
  process.exitCode = fails ? 1 : 0;
}
void main();
void projectLandmarks; void mannequinLandmarks; void mapRig;
