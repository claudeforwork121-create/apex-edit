// Puts the shared test media for the headless e2e checks into www/media, so they run from a fresh
// checkout. Usage: node fixtures.mjs   (needs network for the three.js sample models, ffmpeg for
// the videos). Files that are already there are kept. Charles's own models (Halo armour, maps,
// FBX faces) are not public and stay local-only; the checks that use them say so when missing.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import * as THREE from "three";

const dir = new URL("../packages/engine/tools/headless/www/media/", import.meta.url).pathname;
fs.mkdirSync(dir, { recursive: true });
const have = (n) => fs.existsSync(path.join(dir, n));
const done = [], skipped = [];

// 1. three.js sample characters (MIT), pinned to a release.
const THREE_REL = "r170";
for (const n of ["Xbot.glb", "Soldier.glb", "facecap.glb"]) {
  if (have(n)) continue;
  const r = await fetch(`https://raw.githubusercontent.com/mrdoob/three.js/${THREE_REL}/examples/models/gltf/${n}`);
  if (!r.ok) { skipped.push(`${n} (HTTP ${r.status})`); continue; }
  fs.writeFileSync(path.join(dir, n), Buffer.from(await r.arrayBuffer())); done.push(n);
}
const robot = new URL("../packages/engine/test/fixtures/RobotExpressive.glb", import.meta.url).pathname;
if (!have("RobotExpressive.glb") && fs.existsSync(robot)) { fs.copyFileSync(robot, path.join(dir, "RobotExpressive.glb")); done.push("RobotExpressive.glb"); }

// 2. Simple props, written as GLB: a table (1.2 × 0.8 m top at 0.75 m), a pizza slice and a fist-sized ball.
function glb(meshes) {
  const nodes = [], gltfMeshes = [], accessors = [], views = [], chunks = []; let off = 0;
  const push = (arr, target) => { const b = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength); views.push({ buffer: 0, byteOffset: off, byteLength: b.length, ...(target ? { target } : {}) }); chunks.push(b); off += b.length; const pad = (4 - (off % 4)) % 4; if (pad) { chunks.push(Buffer.alloc(pad)); off += pad; } return views.length - 1; };
  for (const [name, g] of meshes) {
    const geo = g.index ? g.toNonIndexed() : g; geo.computeVertexNormals(); geo.computeBoundingBox();
    const pos = new Float32Array(geo.attributes.position.array), nor = new Float32Array(geo.attributes.normal.array);
    const bb = geo.boundingBox;
    accessors.push({ bufferView: push(pos, 34962), componentType: 5126, count: pos.length / 3, type: "VEC3", min: bb.min.toArray(), max: bb.max.toArray() });
    accessors.push({ bufferView: push(nor, 34962), componentType: 5126, count: nor.length / 3, type: "VEC3" });
    gltfMeshes.push({ name, primitives: [{ attributes: { POSITION: accessors.length - 2, NORMAL: accessors.length - 1 }, material: 0 }] });
    nodes.push({ name, mesh: gltfMeshes.length - 1 });
  }
  const bin = Buffer.concat(chunks);
  const json = { asset: { version: "2.0", generator: "apex-edit fixtures" }, scene: 0, scenes: [{ nodes: nodes.map((_n, i) => i) }], nodes, meshes: gltfMeshes, accessors, bufferViews: views, buffers: [{ byteLength: bin.length }], materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.7, 0.6, 0.5, 1], metallicFactor: 0, roughnessFactor: 0.8 } }] };
  let js = Buffer.from(JSON.stringify(json)); js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(12); head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + js.length + 8 + bin.length, 8);
  const ch = (len, type) => { const b = Buffer.alloc(8); b.writeUInt32LE(len, 0); b.writeUInt32LE(type, 4); return b; };
  return Buffer.concat([head, ch(js.length, 0x4e4f534a), js, ch(bin.length, 0x004e4942), bin]);
}
const box = (w, h, d, x, y, z) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);
const props = {
  "table.glb": () => [["Top", box(1.2, 0.04, 0.8, 0, 0.73, 0)], ...[[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([sx, sz], i) => [`Leg ${i + 1}`, box(0.05, 0.71, 0.05, sx * 0.56, 0.355, sz * 0.36)])],
  "pizza.glb": () => {
    // A finely divided slice with a raised crust at the wide end (the soft-body brush paints
    // vertices, so it needs plenty; the e2e stroke aims just above the crust).
    const A = [-0.15, -0.09], B = [0.12, 0], C = [-0.15, 0.09], N = 24, pos = [];
    const H = (x) => (x < -0.11 ? 0.028 : 0.012);
    const at = (i, j) => { const u = i / N, v = j / N, w = 1 - u - v; return [A[0] * w + B[0] * u + C[0] * v, -(A[1] * w + B[1] * u + C[1] * v)]; };
    // Wind each face so it points up (top, y = T) or down (bottom, y = 0).
    const tri = (p, q, r, y, up) => { const ny = (q[1] - p[1]) * (r[0] - p[0]) - (q[0] - p[0]) * (r[1] - p[1]); for (const k of (ny > 0) === up ? [p, q, r] : [p, r, q]) pos.push(k[0], up ? H(k[0]) : y, k[1]); };
    for (let i = 0; i < N; i++) for (let j = 0; j < N - i; j++) {
      const a = at(i, j), b = at(i + 1, j), c = at(i, j + 1);
      tri(a, b, c, 0, true); tri(a, b, c, 0, false);
      if (i + j < N - 1) { const d = at(i + 1, j + 1); tri(b, d, c, 0, true); tri(b, d, c, 0, false); }
    }
    const edge = (p, q) => { for (let k = 0; k < N; k++) { const t0 = k / N, t1 = (k + 1) / N; const a = [p[0] + (q[0] - p[0]) * t0, -(p[1] + (q[1] - p[1]) * t0)], b = [p[0] + (q[0] - p[0]) * t1, -(p[1] + (q[1] - p[1]) * t1)]; pos.push(a[0], 0, a[1], b[0], 0, b[1], b[0], H(b[0]), b[1], a[0], 0, a[1], b[0], H(b[0]), b[1], a[0], H(a[0]), a[1]); } };
    edge(A, B); edge(B, C); edge(C, A);
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); return [["Slice", g]];
  },
  "fist.glb": () => [["Fist", new THREE.SphereGeometry(0.05, 24, 16).scale(1, 0.9, 1.2)]],
};
for (const [n, make] of Object.entries(props)) if (!have(n)) { fs.writeFileSync(path.join(dir, n), glb(make())); done.push(n); }

// 3. Videos and a picture made with ffmpeg (recipes from the checks' headers).
const ff = (...a) => execFileSync("ffmpeg", ["-loglevel", "error", "-y", ...a], { cwd: dir });
let ffmpeg = true; try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); } catch { ffmpeg = false; }
const media = {
  "green.png": () => ff("-f", "lavfi", "-i", "color=0x00ff00:s=64x64", "-frames:v", "1", "green.png"),
  "colors.webm": () => ff("-f", "lavfi", "-i", "color=red:s=320x180:d=1:r=30", "-f", "lavfi", "-i", "color=blue:s=320x180:d=1:r=30", "-filter_complex", "[0][1]concat=n=2:v=1", "-c:v", "libvpx-vp9", "-b:v", "200k", "colors.webm"),
  "track.mp4": () => {
    ff("-f", "lavfi", "-i", "mandelbrot=s=1280x720:end_pts=1,trim=end_frame=1", "-frames:v", "1", "_bg.png");
    ff("-f", "lavfi", "-i", "testsrc2=s=96x96", "-frames:v", "1", "_obj.png");
    ff("-loop", "1", "-framerate", "30", "-i", "_bg.png", "-loop", "1", "-framerate", "30", "-i", "_obj.png", "-filter_complex", "[0][1]overlay=x='200+6*n':y='150+3*n':format=rgb,format=yuv420p", "-t", "2", "-c:v", "libx264", "-crf", "12", "-g", "30", "-bf", "2", "track.mp4");
    for (const t of ["_bg.png", "_obj.png"]) fs.rmSync(path.join(dir, t), { force: true });
  },
};
for (const [n, make] of Object.entries(media)) {
  if (have(n)) continue;
  if (!ffmpeg) { skipped.push(`${n} (no ffmpeg)`); continue; }
  try { make(); done.push(n); } catch (e) { skipped.push(`${n} (${e.message.split("\n")[0]})`); }
}

console.log(`[fixtures] ${dir}\n  added: ${done.join(", ") || "nothing (all present)"}${skipped.length ? `\n  skipped: ${skipped.join(", ")}` : ""}`);
