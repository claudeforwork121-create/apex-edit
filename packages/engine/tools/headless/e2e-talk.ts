// Talk motion for a character with no face (helmet, mask, robot): the three.js "Xbot.glb"
// mannequin (Mixamo rig, no blend shapes) stands in for an armoured suit. Synthetic speech
// (two phrases of syllables) goes through speechEnvelope → talkBones → applyTalkMotion.
//   curl -L -o www/media/Xbot.glb https://raw.githubusercontent.com/mrdoob/three.js/dev/examples/models/gltf/Xbot.glb
// Checks: the head nods on stressed syllables, looks somewhere different per phrase, is still in
// pauses and back at rest after the line. ?video also streams 30 fps frames (talk.raw) and the
// audio (talk.f32, 16 kHz mono) for ffmpeg.
import * as THREE from "three";
import { modelInfo } from "../../src/scene/model-loader";
import { loadModelFile } from "../../src/scene/scene-module";
import { SceneGraph, applyRenderSettings, prepareCamera } from "../../src/scene/scene-graph";
import { applyTalkMotion, speechEnvelope, talkBones } from "../../../../apps/desktop/src/renderer/model/posing";
import { evaluate } from "@apex/contract";

const F = 705_600_000, SR = 16000, BPS = 100;
const out: Record<string, unknown> = {};
(window as any).apex = { mediaUrl: (p: string) => `/media/${encodeURIComponent(p.split("/").pop()!)}` };
(window as any).apexEngine = { invoke: async (ch: string) => { if (ch === "apex-engine:find-textures") return []; throw new Error(`no ${ch}`); }, send() {}, onEvent: () => () => undefined };
const z = (v: unknown) => ({ value: v });

function syllable(f1: number, f2: number, sec: number, amp: number): Float32Array {
  const n = Math.round(sec * SR), x = new Float32Array(n);
  const f0 = 110 + 20 * Math.random();
  for (let i = 0; i < n; i += Math.round(SR / f0)) x[i] = 1;
  let y = x;
  for (const [f, bw] of [[f1, 90], [f2, 110], [2700, 160]] as const) {
    const r = Math.exp((-Math.PI * bw) / SR), c = 2 * r * Math.cos((2 * Math.PI * f) / SR), r2 = r * r, o = new Float32Array(n);
    for (let i = 0; i < n; i++) o[i] = y[i]! + c * (o[i - 1] ?? 0) - r2 * (o[i - 2] ?? 0);
    y = o;
  }
  let pk = 0; for (const v of y) pk = Math.max(pk, Math.abs(v));
  return y.map((v, i) => (v / pk) * amp * Math.min(1, i / (0.02 * SR), (n - i) / (0.03 * SR)));
}

(async () => {
  try {
    const m = await loadModelFile("/x/Xbot.glb");
    const info = modelInfo("glb", m);
    out.morphs = (info.morphTargets ?? []).length;
    const boneNames: string[] = []; m.root.traverse((o: THREE.Object3D) => { if ((o as THREE.Bone).isBone) boneNames.push(o.name); });
    const tb = talkBones(boneNames);
    out.bones = tb;
    if (!tb) throw new Error("no head bone");
    // "We move at dawn. | Nobody leaves the compound until I say so." — two phrases, stressed syllables louder.
    const vowels: [number, number][] = [[760, 1300], [550, 1850], [300, 2300], [520, 920], [340, 780], [650, 1100]];
    const phrase = (n: number, stress: number[]) => { const parts: Float32Array[] = []; for (let i = 0; i < n; i++) { const [a, b] = vowels[(i * 7 + n) % vowels.length]!; parts.push(syllable(a, b, 0.14 + (stress.includes(i) ? 0.08 : 0), stress.includes(i) ? 0.45 : 0.18), new Float32Array(Math.round(0.05 * SR))); } return parts; };
    const parts = [new Float32Array(Math.round(0.6 * SR)), ...phrase(5, [1, 3]), new Float32Array(Math.round(0.9 * SR)), ...phrase(10, [0, 4, 8]), new Float32Array(Math.round(1.0 * SR))];
    const total = parts.reduce((s, p) => s + p.length, 0), audio = new Float32Array(total);
    let o = 0; for (const p of parts) { audio.set(p, o); o += p.length; }
    const dur = total / SR; out.seconds = Math.round(dur * 100) / 100;
    const per = SR / BPS, peaks = new Float32Array(Math.ceil(total / per) * 2);
    for (let b = 0; b < peaks.length / 2; b++) { let lo = 0, hi = 0; for (let i = Math.floor(b * per); i < Math.min(total, (b + 1) * per); i++) { lo = Math.min(lo, audio[i]!); hi = Math.max(hi, audio[i]!); } peaks[2 * b] = lo; peaks[2 * b + 1] = hi; }
    const env = speechEnvelope(peaks);
    const obj: any = { id: "spartan", name: "Armoured soldier", kind: "model", mediaId: "xb", transform: { position: z([0, 0, 0]), rotation: z([0, 0, 0]), scale: z([1, 1, 1]) }, visible: z(true), locked: false, materials: [], castShadow: true, receiveShadow: true, poses: {}, morphs: {} };
    out.keys = applyTalkMotion(obj, tb, env, BPS, (i) => Math.round((i / BPS) * F), 12345);
    const asset: any = { id: "xb", kind: "model3d", name: "Xbot.glb", path: "/x/Xbot.glb", sizeBytes: 1, duration: 0, importedAt: "", model: info };
    const light = (id: string, type: string, p: number[], i: number) => ({ id, name: id, kind: "light", lightType: type, transform: { position: z(p), rotation: z([0, 0, 0]), scale: z([1, 1, 1]) }, visible: z(true), locked: false, color: z([1, 1, 1]), intensity: z(i), range: z(0), angle: z(30), penumbra: z(0.2), castShadow: type === "directional" });
    const scene: any = { id: "sc", name: "Talk", objects: [obj, light("key", "directional", [2, 4, 3], 2.6), light("fill", "hemisphere", [0, 5, 0], 1.1)], duration: Math.round(dur * F), unitScale: 1,
      environment: { background: { type: "color", color: [0.16, 0.18, 0.21, 1] }, ambient: z([0.4, 0.4, 0.42, 0.5]), groundPlane: { enabled: true, shadowOnly: false, height: 0 } },
      render: { toneMapping: "aces", exposure: z(0), shadows: "soft", ambientOcclusion: false, bloom: { enabled: false, strength: 0, threshold: 1 }, antialias: "msaa4" } };
    const src = { get: () => m, request: async () => m, asset: () => asset };
    const g = new SceneGraph(src as any, () => undefined);
    g.sync(scene); g.update(0);
    const root = g.modelRootOf("spartan")!;
    const headTop = root.getObjectByName(boneNames.find((b) => /headtop/i.test(b)) ?? tb.head)!;
    const headObj = root.getObjectByName(tb.head)!;
    // Head direction over time: where the top of the head points relative to the neck, in world space.
    const sample = (sec: number) => { g.update(Math.round(sec * F)); root.updateMatrixWorld(true); const a = headObj.getWorldPosition(new THREE.Vector3()), b = headTop.getWorldPosition(new THREE.Vector3()); return b.sub(a).normalize(); };
    const rest = sample(0.1);
    const ang = (v: THREE.Vector3) => Math.round(THREE.MathUtils.radToDeg(v.angleTo(rest)) * 100) / 100;
    const series: number[] = []; const fwd: number[] = [];
    for (let s = 0; s < dur; s += 0.05) { const v = sample(s); series.push(ang(v)); fwd.push(Math.round((v.z - rest.z) * 1000) / 1000); }
    const at = (s: number) => series[Math.round(s / 0.05)]!;
    // Phrase windows (seconds) from the audio layout.
    const p1 = [0.6, 0.6 + 5 * 0.19 + 0.16], p2s = p1[1]! + 0.9, p2 = [p2s, p2s + 10 * 0.19 + 0.24];
    const maxIn = (a: number, b: number) => Math.max(...series.slice(Math.round(a / 0.05), Math.round(b / 0.05)));
    out.maxNodPhrase1 = maxIn(p1[0]!, p1[1]!); out.maxNodPhrase2 = maxIn(p2[0]!, p2[1]!);
    out.beforeSpeech = at(0.4); out.afterLine = at(dur - 0.15);
    // Nods tip the head forward (towards the viewer, +Z for a Mixamo character).
    out.forwardAtPeak = Math.max(...fwd);
    const dir1 = sample((p1[0]! + p1[1]!) / 2 + 0.25), dir2 = sample((p2[0]! + p2[1]!) / 2);
    out.lookChangeBetweenPhrases = Math.round(THREE.MathUtils.radToDeg(dir1.angleTo(dir2)) * 100) / 100;
    const fails: string[] = [];
    if (!((out.maxNodPhrase1 as number) > 2 && (out.maxNodPhrase2 as number) > 2)) fails.push("head barely moves while talking");
    if ((out.maxNodPhrase1 as number) > 15 || (out.maxNodPhrase2 as number) > 15) fails.push("head motion is too big");
    if ((out.beforeSpeech as number) > 0.3) fails.push("head moves before the line starts");
    if ((out.afterLine as number) > 0.3) fails.push("head doesn't settle after the line");
    if (!((out.forwardAtPeak as number) > 0.01)) fails.push("nods tip the head backwards");
    out.fails = fails;

    // Contact sheet: before, stressed syllables, pause, after.
    const W = 320, H = 320, times: [string, number][] = [["before", 0.4], ["stress 1", 0.6 + 0.19 + 0.12], ["stress 2", 0.6 + 3 * 0.19 + 0.12], ["pause", p1[1]! + 0.6], ["2nd phrase", p2[0]! + 0.15], ["stress", p2[0]! + 4 * 0.19 + 0.1], ["stress", p2[0]! + 8 * 0.19 + 0.12], ["after", dur - 0.1]];
    const sheet = new OffscreenCanvas(W * 4, H * 2), sg = sheet.getContext("2d")!;
    const canvas = document.createElement("canvas"); canvas.width = W; canvas.height = H;
    const r = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true }); r.outputColorSpace = THREE.SRGBColorSpace; r.setSize(W, H, false); r.shadowMap.enabled = true;
    const cam = new THREE.PerspectiveCamera(30, 1, 0.05, 100);
    g.update(0); root.updateMatrixWorld(true);
    const hp = headObj.getWorldPosition(new THREE.Vector3());
    const frame = (c: THREE.PerspectiveCamera) => { c.position.set(hp.x + 1.1, hp.y + 0.05, hp.z + 0.25); c.lookAt(hp.x, hp.y - 0.05, hp.z); };
    for (const [i, [label, s]] of times.entries()) {
      g.update(Math.round(s * F)); applyRenderSettings(r, scene, Math.round(s * F)); frame(cam); prepareCamera(cam, W, H);
      r.render(g.scene, cam); sg.drawImage(canvas, (i % 4) * W, Math.floor(i / 4) * H);
      sg.fillStyle = "#fff"; sg.font = "bold 20px sans-serif"; sg.fillText(label, (i % 4) * W + 10, Math.floor(i / 4) * H + 26);
      // Head rotation at this frame, degrees from rest (nod X · turn Y · tilt Z).
      const hr = evaluate(obj.poses[tb.head].rotation, Math.round(s * F)) as number[];
      sg.fillStyle = "rgba(0,0,0,0.55)"; sg.fillRect((i % 4) * W, Math.floor(i / 4) * H + H - 34, W, 34);
      sg.fillStyle = "#fff"; sg.font = "16px monospace"; sg.fillText(`nod ${hr[0]!.toFixed(1)}° turn ${hr[1]!.toFixed(1)}° tilt ${hr[2]!.toFixed(1)}°`, (i % 4) * W + 8, Math.floor(i / 4) * H + H - 12);
    }
    await fetch("/upload/talk-sheet.png", { method: "POST", body: await sheet.convertToBlob({ type: "image/png" }) });

    if (location.search.includes("video")) {
      const VW = 960, VH = 540;
      const vc = document.createElement("canvas"); vc.width = VW; vc.height = VH;
      const vr = new THREE.WebGLRenderer({ canvas: vc, antialias: true, preserveDrawingBuffer: true }); vr.outputColorSpace = THREE.SRGBColorSpace; vr.setSize(VW, VH, false); vr.shadowMap.enabled = true;
      const c2 = document.createElement("canvas"); c2.width = VW; c2.height = VH; const x2 = c2.getContext("2d", { willReadFrequently: true })!;
      const vcam = new THREE.PerspectiveCamera(28, VW / VH, 0.05, 100);
      for (let s = 0; s < dur; s += 1 / 30) {
        g.update(Math.round(s * F)); applyRenderSettings(vr, scene, Math.round(s * F));
        vcam.position.set(hp.x + 1.1, hp.y + 0.1, hp.z + 2.2); vcam.lookAt(hp.x, hp.y - 0.25, hp.z); prepareCamera(vcam, VW, VH);
        vr.render(g.scene, vcam); x2.drawImage(vc, 0, 0);
        const e = env[Math.min(env.length - 1, Math.round(s * BPS))]!;
        x2.fillStyle = "rgba(0,0,0,0.45)"; x2.fillRect(0, VH - 38, VW, 38);
        x2.fillStyle = "#6fb6ff"; x2.fillRect(VW - 214, VH - 26, 200 * e, 14); x2.strokeStyle = "#fff"; x2.strokeRect(VW - 214, VH - 26, 200, 14);
        x2.fillStyle = "#fff"; x2.font = "20px sans-serif"; x2.fillText(`Talk motion, no face rig · ${s.toFixed(2)} s`, 14, VH - 12);
        await fetch("/upload/talk.raw", { method: "POST", body: x2.getImageData(0, 0, VW, VH).data });
      }
      await fetch("/upload/talk.f32", { method: "POST", body: audio });
    }
    (window as any).__result = { ok: fails.length === 0, ...out };
  } catch (e) {
    (window as any).__result = { ok: false, error: String((e as Error)?.stack ?? e), ...out };
  }
})();
