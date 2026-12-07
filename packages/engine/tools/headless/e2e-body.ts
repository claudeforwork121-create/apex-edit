// Whole-body keyframe motion on a Mixamo rig (three.js "Xbot.glb", see e2e-talk.ts for the URL):
// 0–3.4 s stand up from cross-legged, then 4–9 s talk with speech-driven arm and hand gestures
// (exaggeration from ?x=, default 2). Contact sheet with per-joint angles from two views, checks
// that the feet stay on the floor while rising and the body never sinks into it.
// ?video streams 30 fps frames (body.raw) and audio (body.f32, 16 kHz) for ffmpeg.
import * as THREE from "three";
import { evaluate } from "@apex/contract";
import { modelInfo } from "../../src/scene/model-loader";
import { loadModelFile } from "../../src/scene/scene-module";
import { SceneGraph, applyRenderSettings, prepareCamera } from "../../src/scene/scene-graph";
import { speechEnvelope } from "../../../../apps/desktop/src/renderer/model/posing";
import { applyFullBody, applySpeechGestures, humanoidRig } from "../../../../apps/desktop/src/renderer/model/body-motion";

const F = 705_600_000, SR = 16000, BPS = 100, TALK = 4;
const X = Number(new URLSearchParams(location.search).get("x") ?? 2);
const out: Record<string, unknown> = {};
(window as any).apex = { mediaUrl: (p: string) => `/media/${encodeURIComponent(p.split("/").pop()!)}` };
(window as any).apexEngine = { invoke: async (ch: string) => { if (ch === "apex-engine:find-textures") return []; throw new Error(`no ${ch}`); }, send() {}, onEvent: () => () => undefined };
const z = (v: unknown) => ({ value: v });
function syllable(sec: number, amp: number): Float32Array { const n = Math.round(sec * SR), x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = (Math.sin(i * 0.19) + 0.5 * Math.sin(i * 0.43)) * amp * Math.min(1, i / 320, (n - i) / 480); return x; }

(async () => {
  try {
    const m = await loadModelFile("/x/Xbot.glb");
    const info = modelInfo("glb", m);
    const rig = humanoidRig(info.bones ?? []); if ("error" in rig) throw new Error(rig.error);
    const K = rig.key; out.mapped = Object.keys(K).length;
    const obj: any = { id: "a", name: "Actor", kind: "model", mediaId: "xb", transform: { position: z([0, 0, 0]), rotation: z([0, 0, 0]), scale: z([1, 1, 1]) }, visible: z(true), locked: false, materials: [], castShadow: true, receiveShadow: true, poses: {}, morphs: {} };
    const k1 = applyFullBody(obj, info.bones!, "standUpCrossLegged", 0);
    // Speech from 4 s: two phrases with stressed syllables.
    const parts: Float32Array[] = [new Float32Array(Math.round(0.3 * SR))];
    const phrase = (n: number, st: number[]) => { for (let i = 0; i < n; i++) parts.push(syllable(st.includes(i) ? 0.22 : 0.14, st.includes(i) ? 0.5 : 0.18), new Float32Array(Math.round(0.06 * SR))); };
    phrase(7, [1, 4, 6]); parts.push(new Float32Array(Math.round(0.7 * SR))); phrase(9, [0, 3, 7]); parts.push(new Float32Array(Math.round(0.9 * SR)));
    const total = parts.reduce((s, p) => s + p.length, 0), audio = new Float32Array(total); let o = 0; for (const p of parts) { audio.set(p, o); o += p.length; }
    const per = SR / BPS, peaks = new Float32Array(Math.ceil(total / per) * 2);
    for (let b = 0; b < peaks.length / 2; b++) { let lo = 0, hi = 0; for (let i = Math.floor(b * per); i < Math.min(total, (b + 1) * per); i++) { lo = Math.min(lo, audio[i]!); hi = Math.max(hi, audio[i]!); } peaks[2 * b] = lo; peaks[2 * b + 1] = hi; }
    const env = speechEnvelope(peaks);
    const k2 = applySpeechGestures(obj, info.bones!, env, BPS, (i) => Math.round((TALK + i / BPS) * F), X);
    out.keys = { standUp: k1, gestures: k2 };
    const dur = TALK + total / SR;
    const asset: any = { id: "xb", kind: "model3d", name: "Xbot.glb", path: "/x/Xbot.glb", sizeBytes: 1, duration: 0, importedAt: "", model: info };
    const light = (id: string, type: string, p: number[], i: number) => ({ id, name: id, kind: "light", lightType: type, transform: { position: z(p), rotation: z([0, 0, 0]), scale: z([1, 1, 1]) }, visible: z(true), locked: false, color: z([1, 1, 1]), intensity: z(i), range: z(0), angle: z(30), penumbra: z(0.2), castShadow: type === "directional" });
    const scene: any = { id: "sc", name: "Body", objects: [obj, light("key", "directional", [2, 4, 3], 2.6), light("fill", "hemisphere", [0, 5, 0], 1.1)], duration: Math.round(dur * F), unitScale: 1,
      environment: { background: { type: "color", color: [0.16, 0.18, 0.21, 1] }, ambient: z([0.4, 0.4, 0.42, 0.5]), groundPlane: { enabled: true, shadowOnly: false, height: 0 } },
      render: { toneMapping: "aces", exposure: z(0), shadows: "soft", ambientOcclusion: false, bloom: { enabled: false, strength: 0, threshold: 1 }, antialias: "msaa4" } };
    const src = { get: () => m, request: async () => m, asset: () => asset };
    const g = new SceneGraph(src as any, () => undefined);
    g.sync(scene); g.update(0);
    const root = g.modelRootOf("a")!;
    const bone = (n: string) => root.getObjectByName(n)!;
    const footL = bone(K.lFoot!), footR = bone(K.rFoot!), toeL = bone(K.lToe ?? K.lFoot!), hips = bone(K.hips!), head = bone(K.head ?? K.hips!);
    const at = (s: number) => { g.update(Math.round(s * F)); root.updateMatrixWorld(true); };
    const wy = (b: THREE.Object3D) => b.getWorldPosition(new THREE.Vector3()).y;
    // Lowest point of the skinned body over time (sinking into the floor) and feet while rising.
    const skinned: THREE.SkinnedMesh[] = []; root.traverse((c) => { if ((c as THREE.SkinnedMesh).isSkinnedMesh) skinned.push(c as THREE.SkinnedMesh); });
    const lowest = () => { let mn = Infinity; const v = new THREE.Vector3(); for (const sm of skinned) { const p = sm.geometry.getAttribute("position"); for (let i = 0; i < p.count; i += 7) { sm.getVertexPosition(i, v); v.applyMatrix4(sm.matrixWorld); mn = Math.min(mn, v.y); } } return mn; };
    const track: Record<string, number>[] = [];
    for (const s of [0, 0.8, 1.2, 1.7, 2.1, 2.5, 3.0, 3.4]) { at(s); track.push({ s, hips: +wy(hips).toFixed(3), head: +wy(head).toFixed(3), ankleL: +wy(footL).toFixed(3), ankleR: +wy(footR).toFixed(3), toeL: +wy(toeL).toFixed(3), lowest: +lowest().toFixed(3) }); }
    out.track = track;
    const fails: string[] = [];
    const sit = track[0]!, stand = track[track.length - 1]!;
    if (!(sit.hips < stand.hips * 0.35)) fails.push(`seated hips too high (${sit.hips} vs standing ${stand.hips})`);
    if (track.some((r) => r.lowest < -0.03)) fails.push("body sinks into the floor");
    if (track.slice(2, 6).some((r) => r.ankleL > 0.2 || r.ankleR > 0.2)) fails.push("feet leave the floor while rising");
    if (!(stand.head > 1.5)) fails.push("doesn't end standing");
    // Gestures: hands come up during speech and go back down after.
    const handL = bone(K.lHand!), handR = bone(K.rHand!);
    at(TALK - 0.2); const restHand = Math.max(wy(handL), wy(handR));
    let maxHand = 0; for (let s = TALK + 0.4; s < dur - 0.8; s += 0.1) { at(s); maxHand = Math.max(maxHand, wy(handL), wy(handR)); }
    at(dur - 0.05); const endHand = Math.max(wy(handL), wy(handR));
    out.hands = { rest: +restHand.toFixed(3), maxWhileTalking: +maxHand.toFixed(3), after: +endHand.toFixed(3) };
    if (!(maxHand > restHand + 0.25)) fails.push("hands don't come up while talking");
    if (Math.abs(endHand - restHand) > 0.05) fails.push("hands don't return after the line");
    out.fails = fails;

    // Contact sheet: 8 moments × front and side, with joint angles.
    const W = 300, H = 340;
    const moments: [string, number][] = [["seated", 0], ["uncross", 0.8], ["squat", 1.7], ["rise", 2.5], ["standing", 3.4], ["phrase 1", TALK + 0.9], ["beat", TALK + 1.6], ["phrase 2", TALK + 2.9]];
    const sheet = new OffscreenCanvas(W * moments.length, H * 2), sg = sheet.getContext("2d")!;
    const canvas = document.createElement("canvas"); canvas.width = W; canvas.height = H;
    const r = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true }); r.outputColorSpace = THREE.SRGBColorSpace; r.setSize(W, H, false); r.shadowMap.enabled = true;
    const cam = new THREE.PerspectiveCamera(32, W / H, 0.05, 100);
    const deg = (b: string | undefined, s: number) => (b && obj.poses[b] ? (evaluate(obj.poses[b].rotation, Math.round(s * F)) as number[]) : [0, 0, 0]);
    for (const [i, [label, s]] of moments.entries()) {
      for (const [row, view] of (["front", "side"] as const).entries()) {
        at(s); applyRenderSettings(r, scene, Math.round(s * F));
        if (view === "front") cam.position.set(0.9, 1.0, 3.6); else cam.position.set(3.7, 1.0, 0.4);
        cam.lookAt(0, 0.75, 0); prepareCamera(cam, W, H); r.render(g.scene, cam);
        sg.drawImage(canvas, i * W, row * H);
        sg.fillStyle = "#fff"; sg.font = "bold 18px sans-serif"; sg.fillText(`${label} · ${s.toFixed(1)} s`, i * W + 8, row * H + 22);
      }
      // Joint angles in the side-view panel (degrees from rest).
      const th = deg(K.lUpLeg, s), kn = deg(K.lLeg, s), sp = deg(K.spine2 ?? K.spine, s), ar = deg(K.rArm, s), el = deg(K.rForeArm, s), hd = deg(K.rHand, s);
      const f = (v: number[]) => v.map((a) => a.toFixed(0).padStart(4)).join(" ");
      const lines = [`         X    Y    Z`, `L hip ${f(th)}`, `L knee${f(kn)}`, `spine ${f(sp)}`, `R arm ${f(ar)}`, `R elbw${f(el)}`];
      sg.fillStyle = "rgba(0,0,0,0.6)"; sg.fillRect(i * W, 2 * H - 112, W, 112);
      sg.fillStyle = "#fff"; sg.font = "14px monospace"; lines.forEach((l, j) => sg.fillText(l, i * W + 8, 2 * H - 96 + j * 18));
    }
    await fetch("/upload/body-sheet.png", { method: "POST", body: await sheet.convertToBlob({ type: "image/png" }) });

    if (location.search.includes("video")) {
      const VW = 960, VH = 540; const vc = document.createElement("canvas"); vc.width = VW; vc.height = VH;
      const vr = new THREE.WebGLRenderer({ canvas: vc, antialias: true, preserveDrawingBuffer: true }); vr.outputColorSpace = THREE.SRGBColorSpace; vr.setSize(VW, VH, false); vr.shadowMap.enabled = true;
      const c2 = document.createElement("canvas"); c2.width = VW; c2.height = VH; const x2 = c2.getContext("2d", { willReadFrequently: true })!;
      const vcam = new THREE.PerspectiveCamera(30, VW / VH, 0.05, 100);
      for (let s = 0; s < dur; s += 1 / 30) {
        at(s); applyRenderSettings(vr, scene, Math.round(s * F)); vcam.position.set(2.2, 1.2, 3.4); vcam.lookAt(0, 0.8, 0); prepareCamera(vcam, VW, VH);
        vr.render(g.scene, vcam); x2.drawImage(vc, 0, 0);
        const th = deg(K.lUpLeg, s), kn = deg(K.lLeg, s), ar = deg(K.rArm, s), el = deg(K.rForeArm, s);
        x2.fillStyle = "rgba(0,0,0,0.5)"; x2.fillRect(0, VH - 40, VW, 40); x2.fillStyle = "#fff"; x2.font = "18px monospace";
        x2.fillText(`${s.toFixed(2)} s  ${s < TALK ? "stand up from cross-legged" : `talking, gestures ×${X}`}   L hip ${th.map((a) => a.toFixed(0)).join("/")}°  L knee ${kn.map((a) => a.toFixed(0)).join("/")}°  R arm ${ar.map((a) => a.toFixed(0)).join("/")}°  R elbow ${el.map((a) => a.toFixed(0)).join("/")}°`, 12, VH - 14);
        await fetch("/upload/body.raw", { method: "POST", body: x2.getImageData(0, 0, VW, VH).data });
      }
      const full = new Float32Array(Math.round(dur * SR)); full.set(audio, Math.round(TALK * SR));
      await fetch("/upload/body.f32", { method: "POST", body: full });
    }
    (window as any).__result = { ok: fails.length === 0, ...out };
  } catch (e) { (window as any).__result = { ok: false, error: String((e as Error)?.stack ?? e), ...out }; }
})();
