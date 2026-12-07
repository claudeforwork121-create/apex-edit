// Spectral visemes on a real ARKit face (three.js "facecap.glb", Face Cap by Bannaflak, used in the
// three.js examples). Needs www/media/facecap.glb:
//   curl -L -o www/media/facecap.glb https://raw.githubusercontent.com/mrdoob/three.js/dev/examples/models/gltf/facecap.glb
// Synthetic speech (formant vowels, an "s", an m/b/p closure) goes through analyzeVisemes → morphCurves →
// applyVisemes, then the face is rendered at each sound into www/uploads/visemes-sheet.png.
// Other rigs (put them in www/media and pass ?model=<file>):
//   Ready Player Me style (Oculus visemes + ARKit): https://raw.githubusercontent.com/met4citizen/TalkingHead/main/avatars/brunette.glb
//   VRM 1.0 / VRoid (Fcl_MTH_*):                   https://raw.githubusercontent.com/vrm-c/vrm-specification/master/samples/VRM1_Constraint_Twist_Sample/vrm/VRM1_Constraint_Twist_Sample.vrm
import * as THREE from "three";
import { evaluate } from "@apex/contract";
import { modelInfo } from "../../src/scene/model-loader";
import { loadModelFile } from "../../src/scene/scene-module";
import { SceneGraph, applyRenderSettings, prepareCamera } from "../../src/scene/scene-graph";
import { analyzeVisemes, applyVisemes, morphCurves, visemeRig } from "../../../../apps/desktop/src/renderer/model/visemes";

const F = 705_600_000, SR = 16000, FPS = 60;
// ?model=<file in www/media> tests another rig (default: facecap.glb, ARKit). Full-body avatars are framed on their head bone.
const MODEL = new URLSearchParams(location.search).get("model") ?? "facecap.glb";
const EXT = MODEL.split(".").pop()!.toLowerCase();
const out: Record<string, unknown> = {};
(window as any).apex = { mediaUrl: (p: string) => `/media/${encodeURIComponent(p.split("/").pop()!)}` };
(window as any).apexEngine = { invoke: async (ch: string) => { if (ch === "apex-engine:find-textures") return []; throw new Error(`no ${ch}`); }, send() {}, onEvent: () => () => undefined };
const z = (v: unknown) => ({ value: v });

function vowel(f1: number, f2: number, sec: number, amp = 0.3): Float32Array {
  const n = Math.round(sec * SR), x = new Float32Array(n);
  for (let i = 0; i < n; i += Math.round(SR / 120)) x[i] = 1;
  let y = x;
  for (const [f, bw] of [[f1, 90], [f2, 110], [2700, 160]] as const) {
    const r = Math.exp((-Math.PI * bw) / SR), c = 2 * r * Math.cos((2 * Math.PI * f) / SR), r2 = r * r, o = new Float32Array(n);
    for (let i = 0; i < n; i++) o[i] = y[i]! + c * (o[i - 1] ?? 0) - r2 * (o[i - 2] ?? 0);
    y = o;
  }
  let pk = 0; for (const v of y) pk = Math.max(pk, Math.abs(v));
  return y.map((v) => (v / pk) * amp);
}
function noise(sec: number, amp: number, highpass: boolean): Float32Array {
  const n = Math.round(sec * SR), y = new Float32Array(n);
  let s = 12345, prev = 0, hp = 0;
  for (let i = 0; i < n; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; const w = (s / 0x7fffffff) * 2 - 1; hp = highpass ? 0.93 * (hp + w - prev) : w; prev = w; y[i] = hp * amp; }
  return y;
}

(async () => {
  try {
    const m = await loadModelFile(`/x/${MODEL}`);
    const info = modelInfo(EXT === "vrm" ? "vrm" : "glb", m);
    out.model = MODEL;
    const morphs = info.morphTargets ?? [];
    out.morphCount = morphs.length;
    const rig = visemeRig(morphs);
    out.rig = rig ? { family: rig.family, shapes: Object.fromEntries([...rig.shapes].map(([v, l]) => [v, l.map(([n, w]) => `${n}:${w}`)])) } : null;
    if (!rig) throw new Error(`no viseme rig on ${MODEL}`);
    // "aa · (m) · oo · ee · s · oh · eh" with pauses.
    const parts: [string, Float32Array][] = [["rest", new Float32Array(Math.round(0.3 * SR))], ["aa", vowel(760, 1300, 0.4)], ["m", new Float32Array(Math.round(0.07 * SR))], ["burst", noise(0.012, 0.5, false)],
      ["oo", vowel(340, 780, 0.4)], ["ee", vowel(300, 2300, 0.4)], ["s", noise(0.25, 0.3, true)], ["oh", vowel(520, 920, 0.4)], ["eh", vowel(550, 1850, 0.4)], ["end", new Float32Array(Math.round(0.3 * SR))]];
    const total = parts.reduce((n, [, p]) => n + p.length, 0), audio = new Float32Array(total);
    const at: Record<string, number> = {};
    let o = 0;
    for (const [k, p] of parts) { audio.set(p, o); at[k] = (o + p.length / 2) / SR; o += p.length; }
    at.m = at.m! + 0.01;
    const curves = morphCurves(analyzeVisemes(audio, SR, FPS), rig);
    const asset: any = { id: "face", kind: "model3d", name: MODEL, path: `/x/${MODEL}`, sizeBytes: 1, duration: 0, importedAt: "", model: info };
    const obj: any = { id: "face", name: "Face", kind: "model", mediaId: "face", transform: { position: z([0, 0, 0]), rotation: z([0, 0, 0]), scale: z([1, 1, 1]) }, visible: z(true), locked: false, materials: [], castShadow: false, receiveShadow: false, poses: {} };
    out.keys = applyVisemes(obj, curves, (i) => Math.round((i / FPS + 0.016) * F));
    const val = (name: string, sec: number) => Math.round(evaluate(obj.morphs[name], Math.round(sec * F)) * 100) / 100;
    const fam = rig.family;
    const pick = (v: string) => rig.shapes.get(v as never)?.[0]?.[0];
    const shownDirect = fam === "visemes" ? ["aa", "PP", "U", "O", "E", "I", "SS"].map(pick).filter((x): x is string => !!x) : [];
    const shown0 = ["jawOpen", "mouthFunnel", "mouthPucker", "mouthClose", "mouthSmile_L", "mouthStretch_L", "mouthRollLower"].map((n) => morphs.find((mm) => mm.toLowerCase() === n.toLowerCase()) ?? morphs.find((mm) => mm.toLowerCase().startsWith(n.toLowerCase().replace(/_l$/, "")))).filter((x): x is string => !!x && !!obj.morphs[x]);
    const shown = fam === "visemes" ? shownDirect : shown0;
    out.values = Object.fromEntries(["aa", "m", "oo", "ee", "s", "oh", "eh"].map((k) => [k, Object.fromEntries(shown.map((n) => [n, val(n, at[k]!)]))]));
    // Render each sound.
    const light = (id: string, type: string, p: number[], i: number) => ({ id, name: id, kind: "light", lightType: type, transform: { position: z(p), rotation: z([0, 0, 0]), scale: z([1, 1, 1]) }, visible: z(true), locked: false, color: z([1, 1, 1, 1]), intensity: z(i), castShadow: false });
    const scene: any = { id: "sc", name: "Visemes", objects: [obj, light("key", "directional", [1, 2, 3], 2.5), light("fill", "hemisphere", [0, 5, 0], 1.0)], duration: 5 * F, unitScale: 1,
      environment: { background: { type: "color", color: [0.2, 0.22, 0.26, 1] }, ambient: z([0.4, 0.4, 0.42, 0.5]), groundPlane: { enabled: false, shadowOnly: true, height: -10 } },
      render: { toneMapping: "aces", exposure: z(0), shadows: "off", ambientOcclusion: false, bloom: { enabled: false, strength: 0, threshold: 1 }, antialias: "msaa4" } };
    const src = { get: () => m, request: async () => m, asset: () => asset };
    const g = new SceneGraph(src as any, () => undefined);
    g.sync(scene); g.update(0);
    const root = g.modelRootOf("face")!;
    const box = new THREE.Box3().setFromObject(root);
    let c = box.getCenter(new THREE.Vector3()); const size = box.getSize(new THREE.Vector3());
    let head: THREE.Object3D | undefined; root.traverse((o) => { if (!head && (o as THREE.Bone).isBone && /(^|[^a-z])head$/i.test(o.name)) head = o; });
    if (head && size.y > 0.8) { root.updateMatrixWorld(true); c = head.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, size.y * 0.035, 0)); size.set(size.y * 0.13, size.y * 0.13, size.y * 0.13); }
    out.framedOn = head && size.y > 0 ? head.name : "box";
    const Wt = 300, Ht = 300, labels = ["rest", "aa", "m", "oo", "ee", "s", "oh", "eh"];
    const sheet = new OffscreenCanvas(Wt * 4, Ht * 2), sg = sheet.getContext("2d")!;
    const canvas = document.createElement("canvas"); canvas.width = Wt; canvas.height = Ht;
    const r = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    r.outputColorSpace = THREE.SRGBColorSpace; r.setSize(Wt, Ht, false);
    const cam = new THREE.PerspectiveCamera(30, 1, 0.01, 100);
    // Frame the lower face: centre a little below the middle of the head, facing it.
    const mouth = c.clone().add(new THREE.Vector3(0, -size.y * 0.18, 0));
    cam.position.copy(mouth).add(new THREE.Vector3(0, 0, Math.max(size.x, size.y) * 1.6));
    cam.lookAt(mouth);
    const lumas: number[][] = [];
    for (const [i, k] of labels.entries()) {
      const t = Math.round((at[k] ?? 0.15) * F);
      g.update(t); applyRenderSettings(r, scene, t); prepareCamera(cam, Wt, Ht);
      r.render(g.scene, cam);
      sg.drawImage(canvas, (i % 4) * Wt, Math.floor(i / 4) * Ht);
      sg.fillStyle = "#fff"; sg.font = "bold 22px sans-serif"; sg.fillText(`"${k}"`, (i % 4) * Wt + 10, Math.floor(i / 4) * Ht + 28);
      const px = (canvas.getContext("webgl2") ? null : null) ?? null; void px;
      const d = sg.getImageData((i % 4) * Wt + Wt * 0.3, Math.floor(i / 4) * Ht + Ht * 0.35, Wt * 0.4, Ht * 0.4).data;
      const l: number[] = []; for (let q = 0; q < d.length; q += 16) l.push(d[q]!); lumas.push(l);
    }
    const diff = (a: number, b: number) => { let s = 0; for (let q = 0; q < lumas[a]!.length; q++) s += Math.abs(lumas[a]![q]! - lumas[b]![q]!); return Math.round(s / lumas[a]!.length * 10) / 10; };
    out.mouthDiffFromRest = Object.fromEntries(labels.slice(1).map((k, j) => [k, diff(0, j + 1)]));
    await fetch(`/upload/visemes-sheet${MODEL === "facecap.glb" ? "" : "-" + MODEL.replace(/\.[a-z]+$/, "")}.png`, { method: "POST", body: await sheet.convertToBlob({ type: "image/png" }) });
    const v = out.values as Record<string, Record<string, number>>;
    const fails: string[] = [];
    const jaw = fam === "visemes" ? pick("aa") : shown.find((n) => /jawopen/i.test(n)), pucker = fam === "visemes" ? (pick("U") ?? pick("O")) : shown.find((n) => /pucker/i.test(n)), close = fam === "visemes" ? pick("PP") : shown.find((n) => /mouthclose/i.test(n));
    if (jaw && !(v.aa![jaw]! > v.ee![jaw]! + 0.15)) fails.push("ah not more open than ee");
    if (pucker && !(v.oo![pucker]! > v.aa![pucker]! + 0.2)) fails.push("oo not puckered");
    if (close && !(v.m![close]! > 0.2)) fails.push("lips not closed on m");
    // Every vowel must visibly move the mouth; consonants only on rigs that have shapes for them (anime VRoid faces have no PP/SS).
    const diffs = out.mouthDiffFromRest as Record<string, number>;
    const need = ["aa", "oo", "oh", "eh", ...(fam === "arkit" || pick("PP") ? ["m"] : []), ...(fam === "arkit" || pick("SS") ? ["s", "ee"] : [])];
    const small = need.filter((k) => diffs[k]! < (fam === "visemes" && !pick("PP") ? 0.3 : 0.5));
    if (small.length) fails.push(`no visible mouth change for: ${small.join(", ")}`);
    out.fails = fails;
    (window as any).__result = { ok: fails.length === 0, ...out };
  } catch (e) {
    (window as any).__result = { ok: false, error: String((e as Error)?.stack ?? e), ...out };
  }
})();
