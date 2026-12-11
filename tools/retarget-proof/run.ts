/**
 * Retarget proof run: copies real CMU motion (BVH) onto several characters with the shared
 * solver and checks the results. Run from the repo root:
 *
 *   npx esbuild tools/retarget-proof/run.ts --bundle --platform=node --outfile=/tmp/proof.js && \
 *     node /tmp/proof.js --clips <dir of .bvh> --rig name=path [--rig …] --out <dir>
 *
 * Rigs are .glb/.gltf/.vrm files (textures are ignored; rest = the bind pose) or "mannequin". Pass checks per clip and
 * rig: no joint past its limit (beyond the recording's own reach), planted feet slide under 2 cm, hands and feet within 2 cm of their
 * contacts, and no limb deeper inside the body than in the recording. Writes report.md and
 * contact-sheet.png (stick figures, recording first) to --out. Test files are never committed.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { BVHLoader } from "three/examples/jsm/loaders/BVHLoader.js";
import { buildMannequin, checkRetarget, mapRig, retargetClip, type Quat, type RigBone, type RetargetRole, type SourceFrame, type Vec3 } from "@apex/contract";

// three's FileLoader reports progress with ProgressEvent, which Node lacks.
(globalThis as unknown as { ProgressEvent: unknown }).ProgressEvent ??= class { constructor(public type: string, o: object) { Object.assign(this, o); } };

const LIMIT_DEG = 0.5, SLIDE_M = 0.02, CONTACT_M = 0.02, INSIDE_M = 0.02, FPS = 30;

interface Rig { name: string; bones: RigBone[]; unit: number; torso?: number; overrides?: Partial<Record<RetargetRole, string | null>> }

// ------------------------------------------------------------------ loading
/** A glTF/GLB with its images and textures removed, as glTF JSON with an embedded buffer. */
function gltfJson(file: string): { json: Record<string, unknown> } {
  const buf = fs.readFileSync(file);
  let json: Record<string, any>; let bin: Buffer | undefined;
  if (buf.readUInt32LE(0) === 0x46546c67) {
    const n = buf.readUInt32LE(12); json = JSON.parse(buf.subarray(20, 20 + n).toString("utf8"));
    const off = 20 + n; if (off + 8 <= buf.length) { const m = buf.readUInt32LE(off); bin = buf.subarray(off + 8, off + 8 + m); }
  } else json = JSON.parse(buf.toString("utf8"));
  json.buffers = (json.buffers ?? []).map((b: { uri?: string; byteLength: number }, i: number) => {
    const data = b.uri && !b.uri.startsWith("data:") ? fs.readFileSync(path.resolve(path.dirname(file), decodeURIComponent(b.uri))) : i === 0 && bin ? bin : undefined;
    return data ? { byteLength: b.byteLength, uri: `data:application/octet-stream;base64,${data.toString("base64")}` } : b;
  });
  delete json.images; delete json.textures; delete json.samplers; delete json.extensionsRequired;
  json.materials = (json.materials ?? []).map((m: { name?: string }) => ({ name: m.name }));
  return { json };
}

export async function loadRig(name: string, file: string): Promise<Rig> {
  if (file === "mannequin") {
    const m = buildMannequin();
    return { name, bones: m.bones, unit: 1, torso: torsoRadius(m.bones, (i) => [m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!], (i) => m.skinIndex[i * 4]!, m.positions.length / 3) };
  }
  const { json } = gltfJson(file);
  const gltf = await new GLTFLoader().parseAsync(JSON.stringify(json), "");
  const root = gltf.scene; root.updateMatrixWorld(true);
  // Rest = the bind pose the mesh was skinned in (a file's node transforms can hold a posed frame).
  if (process.env.PROOF_NODE_REST !== "1") bindPose(root);
  const bones: RigBone[] = []; const objs: THREE.Bone[] = [];
  root.traverse((o) => { const b = o as THREE.Bone; if (b.isBone && b.name) { objs.push(b); bones.push({ name: b.name, ...((b.parent as THREE.Bone | null)?.isBone && b.parent!.name ? { parent: b.parent!.name } : {}), pos: b.position.toArray() as Vec3, rot: b.quaternion.toArray() as Quat }); } });
  const top = objs[0]!.parent!; const s = new THREE.Vector3(); top.getWorldScale(s);
  // VRM: its humanoid table names the bones.
  const ext = (json.extensions as Record<string, any> | undefined)?.VRMC_vrm?.humanoid?.humanBones as Record<string, { node: number }> | undefined;
  const overrides: Partial<Record<RetargetRole, string | null>> = {};
  if (ext) {
    const nodes = json.nodes as { name?: string }[]; const nm = (k: string) => { const i = ext[k]?.node; return i !== undefined ? nodes[i]?.name : undefined; };
    const pairs: [RetargetRole, string][] = [["hips", "hips"], ["spine", "spine"], ["chest", "chest"], ["neck", "neck"], ["head", "head"]];
    for (const S of ["L", "R"] as const) { const w = S === "L" ? "left" : "right"; pairs.push([`shoulder${S}`, `${w}Shoulder`], [`upperArm${S}`, `${w}UpperArm`], [`foreArm${S}`, `${w}LowerArm`], [`hand${S}`, `${w}Hand`], [`thigh${S}`, `${w}UpperLeg`], [`shin${S}`, `${w}LowerLeg`], [`foot${S}`, `${w}Foot`], [`toe${S}`, `${w}Toes`]); }
    for (const [r, k] of pairs) { const n = nm(k); if (n) overrides[r] = n; }
  }
  // Torso radius from the skinned mesh at rest, in skeleton space.
  const inv = new THREE.Matrix4().copy(top.matrixWorld).invert();
  let torso: number | undefined;
  root.traverse((o) => {
    const m = o as THREE.SkinnedMesh; if (!m.isSkinnedMesh || torso !== undefined) return; m.skeleton.update();
    const pos = m.geometry.getAttribute("position"); const si = m.geometry.getAttribute("skinIndex"); const sw = m.geometry.getAttribute("skinWeight");
    const idx = new Map(bones.map((b, i) => [b.name, i] as const));
    const v = new THREE.Vector3();
    const at = (i: number): Vec3 => { m.applyBoneTransform(i, v.fromBufferAttribute(pos, i)).applyMatrix4(m.matrixWorld).applyMatrix4(inv); return [v.x, v.y, v.z]; };
    const dom = (i: number) => { let best = 0, w = -1; for (let k = 0; k < 4; k++) { const x = sw.getComponent(i, k); if (x > w) { w = x; best = si.getComponent(i, k); } } return idx.get(m.skeleton.bones[best]?.name ?? "") ?? -1; };
    torso = torsoRadius(bones, at, dom, pos.count);
  });
  return { name, bones, unit: s.x, ...(torso !== undefined ? { torso } : {}), ...(Object.keys(overrides).length ? { overrides } : {}) };
}

/** Puts every skinned skeleton under `root` into the pose its mesh was bound in. */
export function bindPose(root: THREE.Object3D): void {
  const world = new Map<THREE.Object3D, THREE.Matrix4>();
  root.traverse((o) => { const m = o as THREE.SkinnedMesh; if (m.isSkinnedMesh) m.skeleton.bones.forEach((b, i) => { if (!world.has(b)) world.set(b, m.skeleton.boneInverses[i]!.clone().invert()); }); });
  if (!world.size) return;
  root.updateMatrixWorld(true);
  const done = new Set<THREE.Object3D>();
  const visit = (b: THREE.Object3D) => {
    if (done.has(b)) return; done.add(b);
    const p = b.parent; if (p && world.has(p)) visit(p);
    const pw = p ? (world.get(p) ?? p.matrixWorld) : new THREE.Matrix4();
    const local = pw.clone().invert().multiply(world.get(b)!);
    local.decompose(b.position, b.quaternion, b.scale);
  };
  for (const b of world.keys()) visit(b);
  root.updateMatrixWorld(true);
}

/** 35th percentile of the distance of torso-weighted vertices from the hips–chest line. */
function torsoRadius(bones: RigBone[], at: (i: number) => Vec3, bone: (i: number) => number, n: number): number | undefined {
  const map = mapRig(bones); if (map.missing.length) return undefined;
  const world = restWorld(bones);
  const torsoBones = new Set([map.roles.hips, ...map.spine, map.roles.chest].filter(Boolean).map((b) => bones.findIndex((x) => x.name === b)));
  const a = world[bones.findIndex((b) => b.name === map.roles.hips)]!; const top = map.spine.length ? map.spine[map.spine.length - 1]! : map.roles.chest!;
  const c = world[bones.findIndex((b) => b.name === top)]!;
  const d: number[] = [];
  for (let i = 0; i < n; i++) if (torsoBones.has(bone(i))) d.push(segDist(at(i), a, c));
  if (d.length < 20) return undefined;
  d.sort((x, y) => x - y); return d[Math.floor(d.length * 0.35)];
}
function restWorld(bones: RigBone[]): Vec3[] {
  const m = new Map<string, THREE.Matrix4>(); const out: Vec3[] = [];
  for (const b of bones) {
    const l = new THREE.Matrix4().compose(new THREE.Vector3(...(b.pos ?? [0, 0, 0])), new THREE.Quaternion(...(b.rot ?? [0, 0, 0, 1])), new THREE.Vector3(1, 1, 1));
    const w = b.parent && m.get(b.parent) ? new THREE.Matrix4().multiplyMatrices(m.get(b.parent)!, l) : l; m.set(b.name, w);
    const p = new THREE.Vector3().setFromMatrixPosition(w); out.push([p.x, p.y, p.z]);
  }
  return out;
}
const segDist = (p: Vec3, a: Vec3, b: Vec3) => { const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]; const ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]]; const k = Math.max(0, Math.min(1, (ab[0]! * ap[0]! + ab[1]! * ap[1]! + ab[2]! * ap[2]!) / Math.max(1e-12, ab[0]! ** 2 + ab[1]! ** 2 + ab[2]! ** 2))); return Math.hypot(ap[0]! - ab[0]! * k, ap[1]! - ab[1]! * k, ap[2]! - ab[2]! * k); };

interface Clip { name: string; bones: RigBone[]; frames: SourceFrame[] }
export function loadBvh(file: string): Clip {
  const res = new BVHLoader().parse(fs.readFileSync(file, "utf8"));
  const sk = res.skeleton; for (const b of sk.bones) if (b.name === "ENDSITE") b.name = `${b.parent?.name ?? "Bone"}_End`;
  const root = new THREE.Group(); root.add(sk.bones[0]!);
  const bones: RigBone[] = sk.bones.map((b) => ({ name: b.name, ...((b.parent as THREE.Bone | null)?.isBone ? { parent: b.parent!.name } : {}), pos: b.position.toArray() as Vec3, rot: [0, 0, 0, 1] }));
  const mixer = new THREE.AnimationMixer(root); mixer.clipAction(res.clip).play();
  const frames: SourceFrame[] = []; const n = Math.floor(res.clip.duration * FPS) + 1;
  for (let f = 0; f < n; f++) {
    mixer.setTime(f / FPS);
    const rot: Record<string, Quat> = {}; for (const b of sk.bones) rot[b.name] = b.quaternion.toArray() as Quat;
    frames.push({ rot, hips: sk.bones[0]!.position.toArray() as Vec3 });
  }
  return { name: path.basename(file, ".bvh"), bones, frames };
}

// ------------------------------------------------------------------ drawing
class Canvas {
  px: Uint8Array;
  constructor(public w: number, public h: number) { this.px = new Uint8Array(w * h * 3).fill(250); }
  dot(x: number, y: number, c: [number, number, number], r = 1) { for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const X = Math.round(x + dx), Y = Math.round(y + dy); if (X < 0 || Y < 0 || X >= this.w || Y >= this.h) continue; const k = (Y * this.w + X) * 3; this.px[k] = c[0]; this.px[k + 1] = c[1]; this.px[k + 2] = c[2]; } }
  line(x0: number, y0: number, x1: number, y1: number, c: [number, number, number], r = 1) { const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0))); for (let i = 0; i <= n; i++) this.dot(x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n, c, r); }
  png(): Buffer {
    const crcT = new Int32Array(256).map((_v, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
    const crc = (b: Buffer) => { let c = -1; for (const x of b) c = crcT[(c ^ x) & 255]! ^ (c >>> 8); return (c ^ -1) >>> 0; };
    const chunk = (t: string, d: Buffer) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
    const raw = Buffer.alloc((this.w * 3 + 1) * this.h); for (let y = 0; y < this.h; y++) { raw[y * (this.w * 3 + 1)] = 0; Buffer.from(this.px.buffer, y * this.w * 3, this.w * 3).copy(raw, y * (this.w * 3 + 1) + 1); }
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(this.w, 0); ihdr.writeUInt32BE(this.h, 4); ihdr[8] = 8; ihdr[9] = 2;
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
  }
}
const COLORS: [number, number, number][] = [[90, 90, 90], [40, 110, 200], [200, 80, 40], [40, 150, 80], [150, 60, 170], [190, 140, 20], [20, 140, 150]];

// ------------------------------------------------------------------ main
async function main() {
  const args = process.argv.slice(2); const get = (k: string) => args.flatMap((a, i) => (a === k ? [args[i + 1]!] : []));
  const clipDir = get("--clips")[0]!, out = get("--out")[0] ?? "proof-out";
  const only = get("--only");
  fs.mkdirSync(out, { recursive: true });
  const rigs: Rig[] = [];
  for (const r of get("--rig")) { const [name, file] = r.split("="); const rig = await loadRig(name!, file!); rigs.push(rig); const map = mapRig(rig.bones, rig.overrides); console.log(`${rig.name}: ${rig.bones.length} bones, unit ${rig.unit}, torso radius ${rig.torso !== undefined ? (rig.torso * rig.unit * 100).toFixed(1) + " cm" : "default"}, missing [${map.missing.join(", ")}], fingers ${Object.keys(map.roles).filter((k) => /^(thumb|index|middle|ring|pinky)/.test(k)).length}`); }
  const clips = fs.readdirSync(clipDir).filter((f) => f.endsWith(".bvh") && (!only.length || only.some((o) => f.startsWith(o)))).sort().map((f) => loadBvh(path.join(clipDir, f)));
  const lines: string[] = ["# Retarget proof run", "", `Checks: no joint more than ${LIMIT_DEG}° past its natural limit beyond where the recording itself takes it (performers go past the table's averages; a knee or elbow never bends backwards), planted-foot slide under ${SLIDE_M * 100} cm, contacts within ${CONTACT_M * 100} cm, no limb more than ${INSIDE_M * 100} cm deeper inside the body than in the recording. Motion resampled to ${FPS} fps.`, ""];
  lines.push("| Clip | " + rigs.map((r) => r.name).join(" | ") + " |", "|---|" + rigs.map(() => "---").join("|") + "|");
  let fails = 0;
  const cols = 6, cellW = 70 * (rigs.length + 1), cellH = 170;
  const sheet = new Canvas(cols * cellW, clips.length * cellH);
  for (const [ci, clip] of clips.entries()) {
    const self = retargetClip({ bones: clip.bones, frames: clip.frames }, { bones: clip.bones }, { fps: FPS, contacts: false, limits: false, faceForward: true });
    if ("error" in self) throw new Error(`${clip.name}: ${self.error}`);
    const selfCheck = checkRetarget({ bones: clip.bones }, self);
    const cells: string[] = [];
    const figures: { joints: Vec3[][]; bones: string[]; parents: number[]; up: Vec3; hip: number; draw: Set<string>; hips: number; thighs: [number, number] }[] = [];
    const fig = (r: Exclude<ReturnType<typeof retargetClip>, { error: string }>, bones: RigBone[]) => ({ joints: r.joints, bones: r.bones, parents: bones.map((b) => bones.findIndex((x) => x.name === b.parent)), up: r.up, hip: r.hipHeight, draw: new Set(r.driven), hips: r.bones.indexOf(r.target.roles.hips!), thighs: [r.bones.indexOf(r.target.roles.thighL!), r.bones.indexOf(r.target.roles.thighR!)] as [number, number] });
    figures.push(fig(self, clip.bones));
    for (const rig of rigs) {
      const r = retargetClip({ bones: clip.bones, frames: clip.frames }, { bones: rig.bones, ...(rig.overrides ? { overrides: rig.overrides } : {}) }, { fps: FPS, ...(rig.torso ? { torsoRadius: rig.torso } : {}) });
      if ("error" in r) { cells.push(`can't map: ${r.error}`); fails++; continue; }
      const tgt = { bones: rig.bones, ...(rig.overrides ? { overrides: rig.overrides } : {}) };
      const base = retargetClip({ bones: clip.bones, frames: clip.frames }, tgt, { fps: FPS, limits: false, contacts: false, clearance: false });
      const c = checkRetarget(tgt, r, { ...(rig.torso ? { torsoRadius: rig.torso } : {}), ...("error" in base ? {} : { baseline: base }) });
      const m = rig.unit;
      const inside = c.inside.reduce((best, d, t) => { const ex = (d / r.hipHeight - selfCheck.inside[t]! / self.hipHeight) * r.hipHeight * m; return ex > best.v ? { v: ex, t } : best; }, { v: 0, t: -1 });
      const ok = { lim: c.limit.over <= LIMIT_DEG, slide: c.footSlide.max * m < SLIDE_M, contact: c.contact.max * m < CONTACT_M, inside: inside.v < INSIDE_M };
      const pass = ok.lim && ok.slide && ok.contact && ok.inside; if (!pass) fails++;
      const bad = [!ok.lim && `limit ${c.limit.bone} +${c.limit.over.toFixed(1)}° @${c.limit.frame}`, !ok.slide && `slide ${(c.footSlide.max * m * 100).toFixed(1)} cm ${c.footSlide.side} @${c.footSlide.frame}`, !ok.contact && `contact ${c.contact.bone} ${(c.contact.max * m * 100).toFixed(1)} cm @${c.contact.frame}`, !ok.inside && `${c.insidePart[inside.t]} inside ${(inside.v * 100).toFixed(1)} cm @${inside.t}`].filter(Boolean);
      cells.push(pass ? `pass (slide ${(c.footSlide.max * m * 100).toFixed(1)} cm, contact ${(c.contact.max * m * 100).toFixed(1)} cm, limit +${c.limit.over.toFixed(2)}°)` : `**FAIL** ${bad.join("; ")}`);
      if (r.warnings.length && ci === 0) cells[cells.length - 1] += ` (${r.warnings.join(" ")})`;
      figures.push(fig(r, rig.bones));
    }
    lines.push(`| ${clip.name} | ${cells.join(" | ")} |`);
    // Contact sheet row: `cols` frames, each with the recording then every rig.
    const nF = clip.frames.length;
    for (let k = 0; k < cols; k++) {
      const t = Math.round(((nF - 1) * (k + 0.5)) / cols);
      figures.forEach((f, fi) => {
        const J = f.joints[t]!; const up = f.up; const J0 = f.joints[0]!;
        const thL = J0[f.thighs[0]]!, thR = J0[f.thighs[1]]!;
        let left: Vec3 = [thL[0] - thR[0], thL[1] - thR[1], thL[2] - thR[2]]; const du = left[0] * up[0] + left[1] * up[1] + left[2] * up[2];
        left = [left[0] - up[0] * du, left[1] - up[1] * du, left[2] - up[2] * du]; const ll = Math.hypot(...left) || 1; left = [left[0] / ll, left[1] / ll, left[2] / ll];
        const fwd: Vec3 = [left[1] * up[2] - left[2] * up[1], left[2] * up[0] - left[0] * up[2], left[0] * up[1] - left[1] * up[0]];
        const h = J[f.hips]!; const ground = Math.min(...J.filter((_p, i) => f.draw.has(f.bones[i]!)).map((p) => p[0] * up[0] + p[1] * up[1] + p[2] * up[2]));
        const yaw = 0.6; const sc = 55 / f.hip;
        const proj = (p: Vec3): [number, number] => { const d = [p[0] - h[0], p[1] - h[1], p[2] - h[2]] as Vec3; const x = d[0] * left[0] + d[1] * left[1] + d[2] * left[2], z = d[0] * fwd[0] + d[1] * fwd[1] + d[2] * fwd[2]; const y = p[0] * up[0] + p[1] * up[1] + p[2] * up[2] - ground; return [k * cellW + 35 + fi * 70 + (x * Math.cos(yaw) + z * Math.sin(yaw)) * sc, ci * cellH + cellH - 12 - y * sc]; };
        sheet.line(k * cellW + fi * 70 + 8, ci * cellH + cellH - 12, k * cellW + fi * 70 + 62, ci * cellH + cellH - 12, [200, 200, 200]);
        f.parents.forEach((p, i) => { if (p < 0 || !f.draw.has(f.bones[i]!) || !f.draw.has(f.bones[p]!)) return; const a = proj(J[p]!), b = proj(J[i]!); sheet.line(a[0], a[1], b[0], b[1], COLORS[fi % COLORS.length]!, 0); });
      });
      if (k > 0) for (let y = ci * cellH; y < (ci + 1) * cellH; y++) sheet.dot(k * cellW, y, [220, 220, 220], 0);
    }
    for (let x = 0; x < sheet.w; x++) sheet.dot(x, (ci + 1) * cellH - 1, [180, 180, 180], 0);
    console.log(`${clip.name}: ${cells.join(" | ")}`);
  }
  lines.push("", `Columns in contact-sheet.png: recording (grey), then ${rigs.map((r, i) => `${r.name} (${["blue", "orange", "green", "purple", "yellow", "teal"][i]})`).join(", ")}. One row per clip, six moments across it.`, "", fails ? `${fails} check(s) failed.` : "Every check passed.");
  fs.writeFileSync(path.join(out, "report.md"), lines.join("\n") + "\n");
  fs.writeFileSync(path.join(out, "contact-sheet.png"), sheet.png());
  console.log(fails ? `${fails} failed` : "ALL PASS");
  process.exitCode = fails ? 1 : 0;
}
if (!process.env.PROOF_NO_MAIN) void main();
